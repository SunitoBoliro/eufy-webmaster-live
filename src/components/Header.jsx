import { useState } from 'react';

export default function Header({ connected, cameraCount, accountCount = 0, auth = {}, onSubmitCaptcha }) {
  const [showModal, setShowModal] = useState(false);
  const [captchaCodes, setCaptchaCodes] = useState({});
  const [captchaError, setCaptchaError] = useState(null);
  const [submittingCaptcha, setSubmittingCaptcha] = useState(null);
  const challenges = auth.pendingChallenges || [];

  const submitCaptcha = async (accountId) => {
    try {
      setCaptchaError(null);
      setSubmittingCaptcha(accountId);
      await onSubmitCaptcha(accountId, captchaCodes[accountId]);
      setCaptchaCodes(prev => ({ ...prev, [accountId]: '' }));
    } catch (error) {
      setCaptchaError(error.message);
    } finally {
      setSubmittingCaptcha(null);
    }
  };

  return (
    <header className="header">
      <div className="header-left">
        <h1>Eufy Live Dashboard</h1>
      </div>
      <div className="header-center">
        <span className={`status-indicator ${connected ? 'connected' : 'disconnected'}`}>
          {connected ? 'Connected' : 'Disconnected'}
        </span>
        <span className="camera-count">{cameraCount} cameras</span>
        {accountCount > 0 && <span className="camera-count">{accountCount} accounts</span>}
      </div>
      <div className="header-right">
        <button className="btn-info" onClick={() => setShowModal(true)}>
          About
        </button>
        <button className="btn-fullscreen" title="Toggle Fullscreen">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path>
          </svg>
        </button>
      </div>

      {challenges.length > 0 && (
        <div className="auth-alert">
          {challenges.map((challenge) => (
            <div className="captcha-card" key={challenge.accountId}>
              <div className="captcha-copy">
                <strong>Captcha required</strong>
                <span>{challenge.label}</span>
              </div>
              <img src={challenge.captchaImage} alt={`Captcha for ${challenge.label}`} />
              <input
                type="text"
                inputMode="text"
                value={captchaCodes[challenge.accountId] || ''}
                onChange={(event) => setCaptchaCodes(prev => ({ ...prev, [challenge.accountId]: event.target.value }))}
                placeholder="Enter captcha"
              />
              <button
                className="btn-info"
                disabled={submittingCaptcha === challenge.accountId}
                onClick={() => submitCaptcha(challenge.accountId)}
              >
                {submittingCaptcha === challenge.accountId ? 'Sending' : 'Submit'}
              </button>
            </div>
          ))}
          {captchaError && <div className="captcha-error">{captchaError}</div>}
        </div>
      )}

      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="about-title" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h2 id="about-title">Made with Love By Ash Wood</h2>
              <button className="btn-close-modal" onClick={() => setShowModal(false)} aria-label="Close">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6 6 18"></path>
                  <path d="m6 6 12 12"></path>
                </svg>
              </button>
            </div>
            <div className="modal-body">
              <p>
                This dashboard is built to run on your own server and combine your Eufy cameras into one private view.
              </p>
              <p>
                Privacy policy: your Eufy credentials stay in your local server environment file. Camera names, stream data,
                snapshots, and account details are used only to power this dashboard. This app does not include analytics,
                advertising trackers, or third-party data sharing.
              </p>
              <p>
                Live streams are relayed between Eufy, your server, and your browser. Protect your VPS, keep your .env file
                private, and use HTTPS or a private network when exposing the dashboard outside your home or business.
              </p>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
