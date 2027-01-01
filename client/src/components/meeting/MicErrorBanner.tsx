import { MediaErrorBanner } from './StatusBanners';

interface MicErrorBannerProps {
  message: string;
  isPermissionDenied?: boolean;
  onRetry: () => void;
  onDismiss?: () => void;
}

export function MicErrorBanner({
  message,
  isPermissionDenied = true,
  onRetry,
  onDismiss,
}: MicErrorBannerProps) {
  return (
    <MediaErrorBanner
      kind="mic"
      message={message}
      isPermissionDenied={isPermissionDenied}
      onRetry={onRetry}
      onDismiss={onDismiss}
    />
  );
}
