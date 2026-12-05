/**
 * ScillionMark — the Scillion / Prometheus AI emblem.
 *
 * A sharp six-point star drawn in thin lines, evolving the `*scillion`
 * asterisk into a crest-like mark: pointed, structured, modern. Stroke-based
 * (currentColor) so it stays crisp from 16px up and reads on light or dark.
 *
 * Variants:
 *  - "crest"  (default) — sharp 6-point star inside a hexagonal frame
 *  - "star"   — the bare sharp 6-point star
 *  - "shield" — the star set inside a heraldic shield
 */

type Variant = "crest" | "star" | "shield";

// Sharp 6-point star: outer tips at radius ~9.5, inner notches at ~2.6.
export const STAR6 =
  "M12 2.5 L13.3 9.75 L20.23 7.25 L14.6 12 L20.23 16.75 L13.3 14.25 " +
  "L12 21.5 L10.7 14.25 L3.77 16.75 L9.4 12 L3.77 7.25 L10.7 9.75 Z";

// Hexagonal crest frame (vertex up — gem/shield posture). Top vertex at (12, 1.2).
export const HEX = "M12 1.2 L21.16 6.6 L21.16 17.4 L12 22.8 L2.84 17.4 L2.84 6.6 Z";

// Heraldic shield outline.
const SHIELD = "M4.4 3.2 L19.6 3.2 L19.6 11 Q19.6 18.4 12 22.4 Q4.4 18.4 4.4 11 Z";

export function ScillionMark({
  variant = "crest",
  size = 20,
  strokeWidth = 1.25,
  className,
  title,
}: {
  variant?: Variant;
  size?: number;
  strokeWidth?: number;
  className?: string;
  title?: string;
}) {
  const starScale = variant === "shield" ? 0.62 : 1;
  const starShift = variant === "shield" ? "translate(4.55 4.4)" : undefined;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinejoin="miter"
      strokeMiterlimit={8}
      strokeLinecap="round"
      className={className}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      {title ? <title>{title}</title> : null}

      {variant === "crest" && <path d={HEX} opacity={0.9} />}
      {variant === "shield" && <path d={SHIELD} opacity={0.95} />}

      <g transform={starShift ? `${starShift} scale(${starScale})` : undefined}>
        <path d={STAR6} />
        {/* centre node — a small filled core for weight */}
        <circle cx="12" cy="12" r="1.35" fill="currentColor" stroke="none" />
      </g>
    </svg>
  );
}

/**
 * ScillionLockup — triangular emblem: the "scillion" wordmark forms the top
 * edge, lines run from the first/last letters (s, n) down to the crest's top
 * tip, framing an equilateral triangle with the mark at the apex.
 */
export function ScillionLockup({
  width = 150,
  className,
}: {
  width?: number;
  className?: string;
}) {
  const VB_W = 160;
  const VB_H = 66;

  const crestSize = 38;
  const k = crestSize / 24;

  // Place the crest just under the word; the triangle apex is its BOTTOM vertex
  // (hexagon point at 12,22.8), so the sides run down to the crest's bottom tip.
  const tx = 80 - 12 * k;          // centred horizontally
  const ty = 23 - 1.2 * k;         // crest top tip sits at y ≈ 23
  const L = { x: 42, y: 18 };      // node under the "s"
  const R = { x: 118, y: 18 };     // node under the "n"
  const apex = { x: 80, y: ty + 22.8 * k }; // crest bottom vertex

  return (
    <svg
      width={width}
      height={(width * VB_H) / VB_W}
      viewBox={`0 0 ${VB_W} ${VB_H}`}
      className={className}
      fill="none"
      role="img"
      aria-label="scillion"
    >
      {/* subtle triangle body */}
      <path d={`M${L.x} ${L.y} L${R.x} ${R.y} L${apex.x} ${apex.y} Z`}
        fill="var(--accent)" opacity={0.05} />

      {/* wordmark — the top edge */}
      <text x="80" y="13" textAnchor="middle" fontSize="18" fontWeight={600}
        letterSpacing="1.5" fill="var(--fg)" fontFamily="Outfit, system-ui, sans-serif">
        scillion
      </text>

      {/* crest — drawn on top so the sides pass behind it and meet at its tip */}
      <g transform={`translate(${tx} ${ty}) scale(${k})`}
        stroke="var(--accent)" strokeWidth={1.3 / k} strokeLinejoin="miter"
        strokeMiterlimit={8} strokeLinecap="round">
        <path d={HEX} opacity={0.9} />
        <path d={STAR6} />
        <circle cx="12" cy="12" r="1.35" fill="var(--accent)" stroke="none" />
      </g>
    </svg>
  );
}
