import { useState } from 'react';
import CameraCard from './CameraCard';

export default function CameraGrid({
  cameras,
  loading,
  onSnapshot,
  autoPlayOnlineCameras,
  streamConnected,
  sendStreamMessage,
  registerStreamHandler
}) {
  const [layout, setLayout] = useState('grid');

  if (loading) {
    return (
      <div className="camera-grid loading">
        <div className="loading-spinner"></div>
        <p>Loading cameras...</p>
      </div>
    );
  }

  if (cameras.length === 0) {
    return (
      <div className="camera-grid empty">
        <p>No cameras found</p>
      </div>
    );
  }

  return (
    <div className="camera-grid">
      <div className="grid-controls">
        <select
          value={layout}
          onChange={(e) => setLayout(e.target.value)}
          className="layout-select"
        >
          <option value="grid">Grid (3 columns)</option>
          <option value="list">List</option>
          <option value="compact">Compact (4 columns)</option>
        </select>
      </div>
      <div className={`grid-container ${layout}`}>
        {cameras.map((camera, index) => (
          <CameraCard
            key={camera.serial}
            camera={camera}
            onSnapshot={onSnapshot}
            autoStart={autoPlayOnlineCameras}
            autoStartDelay={index * 1200}
            streamConnected={streamConnected}
            sendStreamMessage={sendStreamMessage}
            registerStreamHandler={registerStreamHandler}
          />
        ))}
      </div>
    </div>
  );
}
