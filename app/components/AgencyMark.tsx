import { clientConfig } from "@/config/tenant.config";

/**
 * Small tenant mark for the top of the collapsed sidebar, taken from
 * `logo.collapsedSvg` in config/tenant.config.ts. Its fills become `currentColor`,
 * so it follows the text color: black in the light theme and white in the dark theme.
 * Renders nothing when the tenant has no mark.
 */
export function AgencyMark({ className = "" }: { className?: string }) {
  const svg = (
    clientConfig.logo as { collapsedSvg?: string }
  ).collapsedSvg?.trim();
  if (!svg) return null;
  const themed = svg
    .replace(/fill="(?!none")[^"]*"/g, 'fill="currentColor"')
    .replace(/fill='(?!none')[^']*'/g, "fill='currentColor'");
  return (
    <div
      role="img"
      aria-label={clientConfig.brand.shortName}
      className={`[&>svg]:h-full [&>svg]:w-auto ${className}`}
      dangerouslySetInnerHTML={{ __html: themed }}
    />
  );
}
