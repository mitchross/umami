import { useConfig } from '@/components/hooks';

const PLACEHOLDER = '{id}';

// Optional link from a Distinct ID to an external tool. Set DISTINCT_ID_LINK_URL to a URL
// containing {id}; DISTINCT_ID_LINK_LABEL sets the link text.
export function DistinctIdLink({ distinctId }: { distinctId?: string }) {
  const config = useConfig();
  const template = config?.distinctIdLinkUrl;

  if (!distinctId || !template?.includes(PLACEHOLDER)) {
    return null;
  }

  const href = template.replaceAll(PLACEHOLDER, encodeURIComponent(distinctId));

  return (
    <a href={href} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 8 }}>
      {config?.distinctIdLinkLabel || 'Open'}
    </a>
  );
}
