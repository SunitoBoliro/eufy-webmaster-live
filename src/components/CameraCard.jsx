import { useState, useRef, useEffect, useCallback } from 'react';

const MP4_CODECS = [
  'video/mp4; codecs="avc1.42E01F"',
  'video/mp4; codecs="avc1.42001F"',
  'video/mp4; codecs="avc1.4D401F"',
  'video/mp4; codecs="avc1.64001F"',
];

function decodeBase64Data(data) {
  const binaryString = atob(data);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function startCodeLength(bytes, offset) {
  if (bytes[offset] === 0 && bytes[offset + 1] === 0 && bytes[offset + 2] === 1) return 3;
  if (bytes[offset] === 0 && bytes[offset + 1] === 0 && bytes[offset + 2] === 0 && bytes[offset + 3] === 1) return 4;
  return 0;
}

function findStartCodes(bytes) {
  const starts = [];
  for (let i = 0; i < bytes.length - 3; i++) {
    const length = startCodeLength(bytes, i);
    if (length > 0) {
      starts.push(i);
      i += length - 1;
    }
  }
  return starts;
}

function concatBytes(chunks) {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function splitAnnexBNals(bytes, previous) {
  const input = previous?.length ? concatBytes([previous, bytes]) : bytes;
  const starts = findStartCodes(input);

  if (starts.length < 2) {
    return { nals: [], remainder: input };
  }

  const nals = [];
  for (let i = 0; i < starts.length - 1; i++) {
    nals.push(input.subarray(starts[i], starts[i + 1]));
  }

  return {
    nals,
    remainder: input.subarray(starts[starts.length - 1])
  };
}

function nalType(nal) {
  const offset = startCodeLength(nal, 0);
  return offset > 0 ? nal[offset] & 0x1f : -1;
}

function isSliceNal(type) {
  return type === 1 || type === 5;
}

function isKeyFrame(nals) {
  return nals.some((nal) => nalType(nal) === 5);
}

export default function CameraCard({
  camera,
  onSnapshot,
  autoStart = true,
  autoStartDelay = 0,
  streamConnected = false,
  sendStreamMessage,
  registerStreamHandler
}) {
  const [streaming, setStreaming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [playbackMode, setPlaybackMode] = useState(null);
  const [movementError, setMovementError] = useState(null);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const mediaSourceRef = useRef(null);
  const sourceBufferRef = useRef(null);
  const queueRef = useRef([]);
  const isAppendingRef = useRef(false);
  const mountedRef = useRef(true);
  const pendingPlayRef = useRef(false);
  const hasPlayedRef = useRef(false);
  const metadataRef = useRef(null);
  const msInitializedRef = useRef(false);
  const bufferPruneIntervalRef = useRef(null);
  const decoderRef = useRef(null);
  const rawRemainderRef = useRef(null);
  const rawFrameNalsRef = useRef([]);
  const rawFrameHasSliceRef = useRef(false);
  const rawTimestampRef = useRef(0);
  const spsRef = useRef(null);
  const ppsRef = useRef(null);
  const hasDecodedKeyFrameRef = useRef(false);
  const startedByAutoRef = useRef(false);
  const activeMoveRef = useRef(null);
  const autoStartTimerRef = useRef(null);
  const playbackWatchdogRef = useRef(null);
  const restartAttemptsRef = useRef(0);

  const tryPlayVideo = useCallback(() => {
    if (videoRef.current && mediaSourceRef.current?.readyState === 'open') {
      videoRef.current.play().catch((err) => {
        console.log('Auto-play blocked, will retry:', err.message);
        pendingPlayRef.current = true;
      });
    }
  }, []);

  const processQueue = useCallback(() => {
    if (!sourceBufferRef.current || queueRef.current.length === 0) {
      isAppendingRef.current = false;
      return;
    }

    if (sourceBufferRef.current.updating) {
      isAppendingRef.current = true;
      return;
    }

    isAppendingRef.current = true;
    const data = queueRef.current.shift();

    try {
      sourceBufferRef.current.appendBuffer(data);
    } catch (err) {
      console.error('Append buffer error:', err);
      if (err.name === 'QuotaExceededError') {
        queueRef.current = [];
        try {
          if (sourceBufferRef.current && !sourceBufferRef.current.updating) {
            sourceBufferRef.current.remove(0, 20);
          }
        } catch (e) {}
      }
      isAppendingRef.current = false;
      if (queueRef.current.length > 0) processQueue();
    }
  }, []);

  const appendToSourceBuffer = useCallback((data) => {
    if (queueRef.current.length > 90) {
      queueRef.current.splice(0, queueRef.current.length - 45);
    }
    queueRef.current.push(data);

    if (
      sourceBufferRef.current &&
      mediaSourceRef.current?.readyState === 'open' &&
      !isAppendingRef.current
    ) {
      processQueue();
    }
  }, [processQueue]);

  const onSourceBufferUpdateEnd = useCallback(() => {
    if (queueRef.current.length > 0) {
      processQueue();
      return;
    }

    isAppendingRef.current = false;
    if (pendingPlayRef.current) tryPlayVideo();
    if (!hasPlayedRef.current && videoRef.current && videoRef.current.paused) {
      hasPlayedRef.current = true;
      videoRef.current.play().catch((err) => {
        console.log('Initial play failed:', err.message);
        pendingPlayRef.current = true;
      });
    }
  }, [processQueue, tryPlayVideo]);

  const initMediaSource = useCallback(() => {
    if (!videoRef.current) return;
    if (mediaSourceRef.current && mediaSourceRef.current.readyState === 'open') return;
    if (msInitializedRef.current) return;
    msInitializedRef.current = true;
    setPlaybackMode('mse');

    const metadataMime = metadataRef.current?.mimeType;
    const codecs = [metadataMime, ...MP4_CODECS].filter(Boolean);
    const supportedCodecs = codecs.filter((mimeType) => MediaSource.isTypeSupported(mimeType));
    if (supportedCodecs.length === 0) {
      setError('MP4 playback is not supported by this browser');
      msInitializedRef.current = false;
      return;
    }

    const mimeType = supportedCodecs[0];
    const mediaSource = new MediaSource();
    mediaSourceRef.current = mediaSource;
    videoRef.current.src = URL.createObjectURL(mediaSource);

    mediaSource.addEventListener('sourceopen', () => {
      if (!mountedRef.current) return;

      try {
        const sourceBuffer = mediaSource.addSourceBuffer(mimeType);
        sourceBufferRef.current = sourceBuffer;
        sourceBuffer.mode = 'sequence';
        sourceBuffer.addEventListener('updateend', onSourceBufferUpdateEnd);
        sourceBuffer.addEventListener('error', (e) => console.error('SourceBuffer error:', e));
        if (queueRef.current.length > 0 && !isAppendingRef.current) processQueue();
        tryPlayVideo();
      } catch (err) {
        setError(`Unable to start MP4 playback: ${err.message}`);
      }
    });

    mediaSource.addEventListener('sourceclose', () => {
      sourceBufferRef.current = null;
      queueRef.current = [];
      isAppendingRef.current = false;
      msInitializedRef.current = false;
    });
  }, [onSourceBufferUpdateEnd, processQueue, tryPlayVideo]);

  const drawFrame = useCallback((frame) => {
    const canvas = canvasRef.current;
    if (!canvas) {
      frame.close();
      return;
    }

    const width = frame.displayWidth || frame.codedWidth || metadataRef.current?.width || 1280;
    const height = frame.displayHeight || frame.codedHeight || metadataRef.current?.height || 720;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.drawImage(frame, 0, 0, width, height);
    frame.close();
  }, []);

  const ensureRawDecoder = useCallback(() => {
    if (decoderRef.current) return true;
    if (!('VideoDecoder' in window) || !('EncodedVideoChunk' in window)) {
      setError('This browser cannot play passthrough streams. Use Chrome/Edge, or set USE_FFMPEG=true and STREAM_MODE=ffmpeg for server-side MP4 fallback.');
      return false;
    }

    try {
      const decoder = new VideoDecoder({
        output: drawFrame,
        error: (err) => {
          console.error('VideoDecoder error:', err);
          setError(`Passthrough decoder error: ${err.message}`);
        }
      });

      decoder.configure({
        codec: 'avc1.42E01F',
        codedWidth: metadataRef.current?.width || undefined,
        codedHeight: metadataRef.current?.height || undefined,
        optimizeForLatency: true,
        avc: { format: 'annexb' }
      });

      decoderRef.current = decoder;
      setPlaybackMode('webcodecs');
      return true;
    } catch (err) {
      setError(`Unable to start passthrough decoder: ${err.message}`);
      return false;
    }
  }, [drawFrame]);

  const decodeRawFrame = useCallback((nals) => {
    if (!nals.length || !ensureRawDecoder()) return;

    const keyFrame = isKeyFrame(nals);
    if (!keyFrame && !hasDecodedKeyFrameRef.current) {
      return;
    }

    let frameNals = nals;
    if (keyFrame && spsRef.current && ppsRef.current) {
      frameNals = [spsRef.current, ppsRef.current, ...nals.filter((nal) => {
        const type = nalType(nal);
        return type !== 7 && type !== 8;
      })];
    }

    try {
      const fps = metadataRef.current?.fps || 15;
      rawTimestampRef.current += Math.round(1000000 / fps);
      decoderRef.current.decode(new EncodedVideoChunk({
        type: keyFrame ? 'key' : 'delta',
        timestamp: rawTimestampRef.current,
        data: concatBytes(frameNals)
      }));
      if (keyFrame) {
        hasDecodedKeyFrameRef.current = true;
      }
    } catch (err) {
      console.warn('Raw frame decode skipped:', err.message);
    }
  }, [ensureRawDecoder]);

  const handleRawVideoData = useCallback((msg) => {
    if (msg.serial !== camera.serial) return;

    const { nals, remainder } = splitAnnexBNals(decodeBase64Data(msg.data), rawRemainderRef.current);
    rawRemainderRef.current = remainder;

    for (const nal of nals) {
      const type = nalType(nal);
      if (type === 7) spsRef.current = nal;
      if (type === 8) ppsRef.current = nal;

      if (isSliceNal(type) && rawFrameHasSliceRef.current) {
        decodeRawFrame(rawFrameNalsRef.current);
        rawFrameNalsRef.current = [];
        rawFrameHasSliceRef.current = false;
      }

      rawFrameNalsRef.current.push(nal);
      if (isSliceNal(type)) rawFrameHasSliceRef.current = true;
    }
  }, [camera.serial, decodeRawFrame]);

  const handleMp4Data = useCallback((msg) => {
    if (msg.serial !== camera.serial) return;

    try {
      if (!mediaSourceRef.current) initMediaSource();
      appendToSourceBuffer(decodeBase64Data(msg.data));
      tryPlayVideo();
    } catch (err) {
      console.error('MP4 data decode error:', err);
    }
  }, [appendToSourceBuffer, camera.serial, initMediaSource, tryPlayVideo]);

  const cleanupPlayback = useCallback(() => {
    if (bufferPruneIntervalRef.current) {
      clearInterval(bufferPruneIntervalRef.current);
      bufferPruneIntervalRef.current = null;
    }

    if (sourceBufferRef.current) {
      sourceBufferRef.current.removeEventListener('updateend', onSourceBufferUpdateEnd);
    }

    if (videoRef.current && mediaSourceRef.current) {
      try {
        if (mediaSourceRef.current.readyState === 'open') mediaSourceRef.current.endOfStream();
      } catch (err) {}
      if (videoRef.current.src) URL.revokeObjectURL(videoRef.current.src);
      videoRef.current.src = '';
      videoRef.current.load();
    }

    if (decoderRef.current) {
      try {
        decoderRef.current.close();
      } catch (err) {}
    }

    mediaSourceRef.current = null;
    sourceBufferRef.current = null;
    decoderRef.current = null;
    queueRef.current = [];
    isAppendingRef.current = false;
    pendingPlayRef.current = false;
    hasPlayedRef.current = false;
    msInitializedRef.current = false;
    rawRemainderRef.current = null;
    rawFrameNalsRef.current = [];
    rawFrameHasSliceRef.current = false;
    spsRef.current = null;
    ppsRef.current = null;
    hasDecodedKeyFrameRef.current = false;
    setPlaybackMode(null);
  }, [onSourceBufferUpdateEnd]);

  const connectStream = useCallback(() => {
    if (streaming || loading || !streamConnected) return;

    setLoading(true);
    setError(null);
    cleanupPlayback();
    metadataRef.current = null;
    rawTimestampRef.current = 0;

    sendStreamMessage?.({ type: 'start_stream', serial: camera.serial });
  }, [camera.serial, cleanupPlayback, loading, sendStreamMessage, streamConnected, streaming]);

  const handleStreamMessage = useCallback((msg) => {
    switch (msg.type) {
      case 'stream_started':
        if (mountedRef.current) {
          setStreaming(true);
          setLoading(false);
          setError(null);
        }
        break;

      case 'stream_metadata':
        metadataRef.current = msg.metadata;
        if (msg.metadata?.container === 'fragmented-mp4') {
          initMediaSource();
        } else {
          ensureRawDecoder();
        }
        break;

      case 'mp4_init':
      case 'mp4_segment':
        handleMp4Data(msg);
        break;

      case 'video_data':
        handleRawVideoData(msg);
        break;

      case 'stream_error':
        if (mountedRef.current) {
          setError(msg.error);
          setLoading(false);
        }
        break;

      case 'stream_stopped':
        if (mountedRef.current) {
          setStreaming(false);
          setLoading(false);
          cleanupPlayback();
        }
        break;

      case 'stream_status':
        if (mountedRef.current) {
          if (msg.status === 'error') setError(msg.error || 'Stream error');
          if (msg.status === 'stopped') {
            setStreaming(false);
            setLoading(false);
            cleanupPlayback();
          }
        }
        break;

      case 'movement_ok':
        if (mountedRef.current) setMovementError(null);
        break;

      case 'movement_error':
        if (mountedRef.current) setMovementError(msg.error);
        break;
    }
  }, [cleanupPlayback, ensureRawDecoder, handleMp4Data, handleRawVideoData, initMediaSource]);

  const disconnectStream = useCallback(() => {
    if (autoStartTimerRef.current) {
      clearTimeout(autoStartTimerRef.current);
      autoStartTimerRef.current = null;
    }
    if (playbackWatchdogRef.current) {
      clearInterval(playbackWatchdogRef.current);
      playbackWatchdogRef.current = null;
    }
    if (activeMoveRef.current) {
      sendStreamMessage?.({
        type: 'move_camera',
        serial: camera.serial,
        direction: activeMoveRef.current,
        command: 'stop'
      });
      activeMoveRef.current = null;
    }
    sendStreamMessage?.({ type: 'stop_stream', serial: camera.serial });
    cleanupPlayback();
    setStreaming(false);
    setLoading(false);
  }, [camera.serial, cleanupPlayback, sendStreamMessage]);

  useEffect(() => {
    return registerStreamHandler?.(camera.serial, handleStreamMessage);
  }, [camera.serial, handleStreamMessage, registerStreamHandler]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      disconnectStream();
    };
  }, [disconnectStream]);

  useEffect(() => {
    if (autoStart && streamConnected && camera.online && !streaming && !loading && !startedByAutoRef.current) {
      startedByAutoRef.current = true;
      autoStartTimerRef.current = setTimeout(() => {
        autoStartTimerRef.current = null;
        if (mountedRef.current && camera.online && streamConnected) connectStream();
      }, autoStartDelay);
    }
  }, [autoStart, autoStartDelay, camera.online, connectStream, loading, streamConnected, streaming]);

  useEffect(() => {
    if (!streamConnected) {
      setStreaming(false);
      setLoading(false);
      cleanupPlayback();
      startedByAutoRef.current = false;
    }
  }, [cleanupPlayback, streamConnected]);

  useEffect(() => {
    if (!camera.online) {
      startedByAutoRef.current = false;
      disconnectStream();
    }
  }, [camera.online, disconnectStream]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onEnded = () => {
      if (mountedRef.current && streaming) handleRestart();
    };
    const onPlaying = () => {
      restartAttemptsRef.current = 0;
      setLoading(false);
      setError(null);
    };

    video.addEventListener('ended', onEnded);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('timeupdate', onPlaying);
    return () => {
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('timeupdate', onPlaying);
    };
  }, [streaming]);

  useEffect(() => {
    if (!streaming || playbackMode !== 'mse') return;

    const startedAt = Date.now();
    playbackWatchdogRef.current = setInterval(() => {
      const video = videoRef.current;
      if (!video || !mountedRef.current || !camera.online) return;

      const stuck = Date.now() - startedAt > 15000 &&
        video.currentTime < 0.2 &&
        video.readyState < 2;

      if (stuck && restartAttemptsRef.current < 4) {
        restartAttemptsRef.current += 1;
        setError('Stream stalled before first frame, restarting...');
        handleRestart(1000 + restartAttemptsRef.current * 1500);
      }
    }, 5000);

    return () => {
      if (playbackWatchdogRef.current) {
        clearInterval(playbackWatchdogRef.current);
        playbackWatchdogRef.current = null;
      }
    };
  }, [camera.online, playbackMode, streaming]);

  useEffect(() => {
    if (!streaming || !sourceBufferRef.current) return;

    bufferPruneIntervalRef.current = setInterval(() => {
      const sb = sourceBufferRef.current;
      const ms = mediaSourceRef.current;
      if (!sb || !ms || ms.readyState !== 'open' || sb.updating) return;

      try {
        const buffered = sb.buffered;
        if (buffered.length > 0) {
          const start = buffered.start(0);
          const end = buffered.end(buffered.length - 1);
          if (end - start > 30) sb.remove(start, end - 15);
        }
      } catch (e) {}
    }, 10000);

    return () => {
      if (bufferPruneIntervalRef.current) {
        clearInterval(bufferPruneIntervalRef.current);
        bufferPruneIntervalRef.current = null;
      }
    };
  }, [streaming]);

  const handleRestart = (delay = 750) => {
    startedByAutoRef.current = false;
    disconnectStream();
    setTimeout(() => {
      if (mountedRef.current && camera.online) connectStream();
    }, delay);
  };

  const captureFromBrowser = () => {
    const source = playbackMode === 'webcodecs' ? canvasRef.current : videoRef.current;
    if (!source) return false;

    const width = source.videoWidth || source.width;
    const height = source.videoHeight || source.height;
    if (!width || !height) return false;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0, width, height);

    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/jpeg', 0.82);
    a.download = `eufy-${camera.serial}-${Date.now()}.jpg`;
    a.click();
    return true;
  };

  const handleSnapshot = () => {
    if (!captureFromBrowser()) onSnapshot(camera.serial);
  };

  const sendMovement = useCallback((direction, command = 'start') => {
    if (!camera.movementSupported) return;
    if (!streamConnected) {
      setMovementError('Start the stream before moving this camera');
      return;
    }

    sendStreamMessage?.({
      type: 'move_camera',
      serial: camera.serial,
      direction,
      command
    });
  }, [camera.movementSupported, camera.serial, sendStreamMessage, streamConnected]);

  const startMovement = (direction) => {
    activeMoveRef.current = direction;
    sendMovement(direction, 'start');
  };

  const stopMovement = (direction = activeMoveRef.current) => {
    if (!direction) return;
    sendMovement(direction, 'stop');
    activeMoveRef.current = null;
  };

  const movementButtonProps = (direction) => ({
    type: 'button',
    className: 'ptz-button',
    onPointerDown: (event) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      startMovement(direction);
    },
    onPointerUp: (event) => {
      event.preventDefault();
      stopMovement(direction);
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    },
    onPointerCancel: () => stopMovement(direction),
    onPointerLeave: () => stopMovement(direction),
    onContextMenu: (event) => event.preventDefault()
  });

  const toggleFullscreen = () => {
    setFullscreen((prev) => !prev);
    if (!fullscreen && videoRef.current) {
      videoRef.current.requestFullscreen?.().catch(() => {});
    } else if (document.fullscreenElement) {
      document.exitFullscreen();
    }
  };

  const toggleMaximized = () => {
    setMaximized((prev) => !prev);
  };

  const statusClass = camera.online ? 'online' : 'offline';
  const streamStatusClass = streaming ? 'streaming' : (loading ? 'loading' : 'stopped');
  const showVideo = streaming && playbackMode === 'mse';
  const showCanvas = streaming && playbackMode === 'webcodecs';

  return (
    <div className={`camera-card ${fullscreen ? 'fullscreen' : ''} ${maximized ? 'maximized' : ''} ${statusClass}`}>
      <div className="camera-header">
        <div className="camera-info">
          <h3 className="camera-name">{camera.name}</h3>
          <div className="camera-meta">
            <span className={`status-badge ${statusClass}`}>
              {camera.online ? 'Online' : 'Offline'}
            </span>
            {camera.battery !== null && (
              <span className="battery-badge">{camera.battery}% battery</span>
            )}
            {camera.wifiSignal !== null && (
              <span className="wifi-badge">{camera.wifiSignal} dBm</span>
            )}
            {camera.resolution && camera.resolution !== 'Unknown' && (
              <span className="resolution-badge">{camera.resolution}</span>
            )}
            {camera.accountLabel && (
              <span className="account-badge">{camera.accountLabel}</span>
            )}
          </div>
        </div>
      </div>

      <div
        className="camera-video-container"
        onDoubleClick={toggleFullscreen}
        style={{ cursor: streaming ? 'default' : 'pointer' }}
      >
        <video
          ref={videoRef}
          className="camera-video"
          muted
          playsInline
          autoPlay
          style={{ display: showVideo ? 'block' : 'none' }}
        />
        <canvas
          ref={canvasRef}
          className="camera-canvas"
          style={{ display: showCanvas ? 'block' : 'none' }}
        />

        {!streaming && (
          <div className="camera-placeholder">
            <div className="placeholder-content">
              <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                <circle cx="12" cy="13" r="4"></circle>
              </svg>
              <p>{camera.name}</p>
              <span className={`stream-status ${streamStatusClass}`}>
                {loading ? 'Starting stream...' : camera.online ? 'Auto-start ready' : 'Offline'}
              </span>
              {error && <span className="error-text">{error}</span>}
            </div>
          </div>
        )}

        {loading && !streaming && (
          <div className="loading-overlay">
            <div className="loading-spinner-small"></div>
            <span>Connecting...</span>
          </div>
        )}
      </div>

      <div className="camera-controls">
        {!streaming && !loading && camera.online && (
          <button className="btn-primary" onClick={connectStream}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="5 3 19 12 5 21 5 3"></polygon>
            </svg>
            Start
          </button>
        )}

        {streaming && (
          <>
            <button className="btn-secondary" onClick={handleRestart} title="Refresh Stream">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M23 4v6h-6"></path>
                <path d="M1 20v-6h6"></path>
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
              </svg>
            </button>
            <button className="btn-secondary" onClick={handleSnapshot} title="Snapshot">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                <circle cx="12" cy="13" r="4"></circle>
              </svg>
            </button>
            <button className="btn-secondary" onClick={toggleMaximized} title={maximized ? 'Minimize' : 'Maximize'}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                {maximized ? (
                  <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3m8 0v-3a2 2 0 0 1 2-2h3"></path>
                ) : (
                  <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path>
                )}
              </svg>
            </button>
            <button className="btn-secondary" onClick={toggleFullscreen} title="Fullscreen">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path>
              </svg>
            </button>
            <button className="btn-danger" onClick={disconnectStream} title="Stop Stream">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="4" width="4" height="16"></rect>
                <rect x="14" y="4" width="4" height="16"></rect>
              </svg>
            </button>
          </>
        )}

        {!camera.online && (
          <span className="offline-badge">Camera Offline</span>
        )}
      </div>

      {camera.movementSupported && (
        <div className="ptz-controls" aria-label={`${camera.name} movement controls`}>
          <button {...movementButtonProps('up')} title="Move Up" aria-label="Move Up">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="12 5 4 17 20 17"></polygon>
            </svg>
          </button>
          <button {...movementButtonProps('left')} title="Move Left" aria-label="Move Left">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="5 12 17 4 17 20"></polygon>
            </svg>
          </button>
          <button
            type="button"
            className="ptz-button"
            onClick={() => sendMovement('rotate360', 'start')}
            title="Rotate 360"
            aria-label="Rotate 360"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 12a9 9 0 1 1-3-6.7"></path>
              <path d="M21 3v6h-6"></path>
            </svg>
          </button>
          <button {...movementButtonProps('right')} title="Move Right" aria-label="Move Right">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="19 12 7 4 7 20"></polygon>
            </svg>
          </button>
          <button {...movementButtonProps('down')} title="Move Down" aria-label="Move Down">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="12 19 4 7 20 7"></polygon>
            </svg>
          </button>
          {movementError && <span className="ptz-error">{movementError}</span>}
        </div>
      )}
    </div>
  );
}
