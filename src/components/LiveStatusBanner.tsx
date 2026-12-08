export interface LiveStatusBannerProps {
  eventTitle?: string;
  scheduleSummary?: string;
  location?: string | null;
  hasDraft: boolean;
  onPreview: () => void;
  onClose: () => void;
}

export function LiveStatusBanner({
  eventTitle,
  scheduleSummary,
  location,
  hasDraft,
  onPreview,
  onClose,
}: LiveStatusBannerProps) {
  return (
    <div className="f2c-root f2c-root--banner" role="status" aria-live="polite">
      <div className="f2c-banner">
        <div className="f2c-banner-top">
          <div className="f2c-banner-status">
            <span className="f2c-live-dot" aria-hidden="true" />
            <div className="f2c-banner-copy">
              <span className="f2c-banner-title">Active — Tracking event details on this page</span>
              {eventTitle && <span className="f2c-banner-sub">{eventTitle}</span>}
              {(scheduleSummary || location) && (
                <span className="f2c-banner-meta">
                  {[scheduleSummary, location].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            className="f2c-close"
            onClick={onClose}
            aria-label="Close status banner"
          >
            ×
          </button>
        </div>

        {hasDraft && (
          <div className="f2c-banner-actions">
            <button
              type="button"
              className="f2c-btn f2c-btn--secondary f2c-btn--sm"
              onClick={onPreview}
            >
              Preview Parsed Details
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
