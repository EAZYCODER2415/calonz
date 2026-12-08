import './OnboardingCard.css';

export interface OnboardingCardProps {
  variant: 'popup' | 'options';
  showConnectCta: boolean;
  onConnectClick?: () => void;
  onDismiss: () => void;
}

export function OnboardingCard({
  variant,
  showConnectCta,
  onConnectClick,
  onDismiss,
}: OnboardingCardProps) {
  return (
    <section
      className={`f2c-onboarding ${variant === 'options' ? 'f2c-onboarding--options' : ''}`}
      aria-labelledby="f2c-onboarding-heading"
    >
      <div className="f2c-onboarding-header">
        <div>
          <h2 id="f2c-onboarding-heading" className="f2c-onboarding-title">
            Welcome to Form2Cal
          </h2>
          <p className="f2c-onboarding-sub">How it works in 3 quick steps</p>
        </div>
        <button
          type="button"
          className="f2c-onboarding-close"
          onClick={onDismiss}
          aria-label="Dismiss welcome guide"
        >
          ×
        </button>
      </div>

      <ol className="f2c-onboarding-steps">
        <li className="f2c-onboarding-step">
          <span className="f2c-step-num" aria-hidden="true">
            1
          </span>
          <div className="f2c-step-copy">
            <span className="f2c-step-title">Connect a Calendar</span>
            <span className="f2c-step-desc">
              Link your Google Calendar or Microsoft Outlook account in Settings (or use 1-click
              .ics downloads anytime).
            </span>
          </div>
        </li>

        <li className="f2c-onboarding-step">
          <span className="f2c-step-num" aria-hidden="true">
            2
          </span>
          <div className="f2c-step-copy">
            <span className="f2c-step-title">Sign Up as Usual</span>
            <span className="f2c-step-desc">
              Fill out any event registration form on <strong>Google Forms</strong> or{' '}
              <strong>Microsoft Forms</strong>.
            </span>
          </div>
        </li>

        <li className="f2c-onboarding-step">
          <span className="f2c-step-num" aria-hidden="true">
            3
          </span>
          <div className="f2c-step-copy">
            <span className="f2c-step-title">Auto-Synced on Submit</span>
            <span className="f2c-step-desc">
              Form2Cal detects the event details when you submit and adds it to your calendar
              automatically.
            </span>
          </div>
        </li>
      </ol>

      <div className="f2c-onboarding-footer">
        {showConnectCta && onConnectClick && (
          <button type="button" className="f2c-onboarding-cta" onClick={onConnectClick}>
            Connect Calendar Account
          </button>
        )}
        <button type="button" className="f2c-onboarding-dismiss" onClick={onDismiss}>
          Got it
        </button>
      </div>
    </section>
  );
}
