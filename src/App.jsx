import { useState, useEffect, useCallback, useRef } from 'react';
import CameraGrid from './components/CameraGrid';
import Header from './components/Header';
import { useWebSocket } from './hooks/useWebSocket';

function App() {
  const [cameras, setCameras] = useState([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [config, setConfig] = useState({
    autoPlayOnlineCameras: true,
    connectedAccounts: 0,
    auth: { pendingChallenges: [], failures: [] }
  });
  const streamHandlersRef = useRef(new Map());

  const wsUrl = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;

  const handleMessage = useCallback((msg) => {
    if (msg.serial && streamHandlersRef.current.has(msg.serial)) {
      streamHandlersRef.current.get(msg.serial)?.(msg);
    }

    switch (msg.type) {
      case 'cameras':
        setCameras(prev => {
          return msg.cameras.map(c => {
            const existing = prev.find(p => p.serial === c.serial);
            return {
              ...c,
              streamStatus: existing?.streamStatus,
              streamError: existing?.streamError
            };
          });
        });
        setLoading(false);
        break;
      case 'camera_update':
        setCameras(prev => prev.map(c => c.serial === msg.camera.serial ? { ...c, ...msg.camera } : c));
        break;
      case 'stream_status':
        setCameras(prev => prev.map(c =>
          c.serial === msg.serial ? { ...c, streamStatus: msg.status, streamError: msg.error } : c
        ));
        break;
    }
  }, []);

  const { sendMessage } = useWebSocket(wsUrl, handleMessage, setConnected);

  const registerStreamHandler = useCallback((serial, handler) => {
    streamHandlersRef.current.set(serial, handler);
    return () => streamHandlersRef.current.delete(serial);
  }, []);

  useEffect(() => {
    const fetchConfig = async () => {
      try {
        const res = await fetch('/api/config');
        if (res.ok) {
          setConfig(await res.json());
        }
      } catch (err) {
        console.warn('Using default frontend config:', err.message);
      }
    };

    const fetchCameras = async () => {
      try {
        const res = await fetch('/api/cameras');
        if (!res.ok) throw new Error('Failed to fetch cameras');
        const data = await res.json();
        setCameras(prev => {
          return data.map(c => {
            const existing = prev.find(p => p.serial === c.serial);
            return {
              ...c,
              streamStatus: existing?.streamStatus,
              streamError: existing?.streamError
            };
          });
        });
      } catch (err) {
        setError(err.message);
      }
    };

    fetchConfig();
    fetchCameras();
    const interval = setInterval(fetchCameras, 30000);
    return () => clearInterval(interval);
  }, []);

  const takeSnapshot = async (serial) => {
    try {
      const res = await fetch(`/api/cameras/${serial}/snapshot`);
      if (!res.ok) throw new Error('Snapshot failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `eufy-${serial}-${Date.now()}.jpg`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Snapshot failed:', err);
    }
  };

  const submitCaptcha = async (accountId, captchaCode) => {
    const res = await fetch(`/api/accounts/${accountId}/captcha`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ captchaCode })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Captcha failed');

    setConfig(prev => ({
      ...prev,
      connectedAccounts: data.auth?.connectedAccounts?.length ?? prev.connectedAccounts,
      auth: data.auth ?? prev.auth
    }));

    const camerasRes = await fetch('/api/cameras');
    if (camerasRes.ok) {
      setCameras(await camerasRes.json());
    }
  };

  return (
    <div className="app">
      <Header
        connected={connected}
        cameraCount={cameras.length}
        accountCount={config.connectedAccounts}
        auth={config.auth}
        onSubmitCaptcha={submitCaptcha}
      />
      <main className="main">
        {error && <div className="error-banner">{error}</div>}
        <CameraGrid
          cameras={cameras}
          loading={loading}
          onSnapshot={takeSnapshot}
          autoPlayOnlineCameras={config.autoPlayOnlineCameras}
          streamConnected={connected}
          sendStreamMessage={sendMessage}
          registerStreamHandler={registerStreamHandler}
        />
      </main>
    </div>
  );
}

export default App;
