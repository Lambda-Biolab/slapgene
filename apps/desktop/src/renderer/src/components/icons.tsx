import type { JSX } from "react";

interface IconProps {
  readonly size?: number;
}

function svgProps(size: number): JSX.IntrinsicElements["svg"] {
  return {
    width: size,
    height: size,
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    focusable: false,
  };
}

export function ScissorsIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <circle cx="5" cy="15" r="2.5" />
      <circle cx="15" cy="15" r="2.5" />
      <path d="M6.8 13.2 14 3M13.2 13.2 6 3" />
    </svg>
  );
}

export function FeatureIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M4 2.5h7.5L16 7v10.5H4z" />
      <path d="M11.5 2.5V7H16" />
    </svg>
  );
}

export function SelectionIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M5 3l9 7-4 1.2L8.4 17z" />
    </svg>
  );
}

export function FlipIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M3 6h11l-2.5-2.5M17 14H6l2.5 2.5" />
      <path d="M14 6l-2.5 2.5M6 14l2.5-2.5" />
    </svg>
  );
}

export function PaintIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M4 16c0-2 1-3 2.5-3H9l7-7-3-3-7 7v2.5" />
      <path d="M12 5l3 3" />
    </svg>
  );
}

export function NumberingIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M6 4v12M3.5 7 6 4l2.5 3M12 5h5M12 10h5M12 15h5" />
    </svg>
  );
}

export function ListIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M7 5h10M7 10h10M7 15h10" />
      <path d="M3.5 5h.01M3.5 10h.01M3.5 15h.01" />
    </svg>
  );
}

export function InfoIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 9v5M10 6.2h.01" />
    </svg>
  );
}

export function SaveIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M4 3h9l3 3v11H4z" />
      <path d="M7 3v5h5V3" />
      <path d="M7 12h6v5H7z" />
    </svg>
  );
}

export function UndoIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M5 8H3V6" />
      <path d="M3.6 8.6A7 7 0 1 1 10 17" />
    </svg>
  );
}

export function RedoIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M15 8h2V6" />
      <path d="M16.4 8.6A7 7 0 1 0 10 17" />
    </svg>
  );
}

export function CopyIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <rect x="7" y="3" width="10" height="11" rx="1.5" />
      <path d="M13 17H4a1 1 0 0 1-1-1V7" />
    </svg>
  );
}

export function PasteIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M7 5H5v12h10V5h-2" />
      <rect x="7" y="3" width="6" height="3" rx="1" />
      <path d="M7 10h6M7 13h5" />
    </svg>
  );
}

export function PrintIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M6 8V3h8v5" />
      <path d="M4 8h12a1 1 0 0 1 1 1v6h-3" />
      <path d="M4 15H3V9a1 1 0 0 1 1-1" />
      <path d="M6 12h8v5H6z" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 14 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="m5 8 5 5 5-5" />
    </svg>
  );
}

/** Forward and reverse primer arrows, SnapGene's primer tool. */
export function PrimerIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M3 6h11l-2.5-2.5M17 14H6l2.5 2.5" />
      <path d="M14 6l-2.5 2.5M6 14l2.5-2.5" />
    </svg>
  );
}

/** An ORF arrow over a DNA helix, the translation/ORF tool. */
export function TranslationIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M3.5 12V4h9" />
      <path d="M9.5 1.5 13.5 4l-4 2.5" />
      <path d="M2 15.5c1.4-1.6 2.9 1.6 4.3 0s2.9 1.6 4.3 0 2.9 1.6 4.4 0" />
      <path d="M2 18c1.4-1.6 2.9 1.6 4.3 0s2.9 1.6 4.3 0 2.9 1.6 4.4 0" />
    </svg>
  );
}

export function AlignmentIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <path d="M3 6h14M5 10h14M3 14h14M5 18h14" />
    </svg>
  );
}

export function SplitSideBySideIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
      <path d="M10 3.5v13" />
    </svg>
  );
}

export function SplitTopBottomIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
      <path d="M2.5 10h15" />
    </svg>
  );
}

/** Several documents behind one circular map: SnapGene's multifile map. */
export function MultifileMapIcon({ size = 18 }: IconProps): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <rect x="2.5" y="5.5" width="9" height="11" rx="1.5" />
      <rect x="7.5" y="3" width="10" height="11" rx="1.5" />
      <circle cx="12.5" cy="8.5" r="2.6" />
    </svg>
  );
}
