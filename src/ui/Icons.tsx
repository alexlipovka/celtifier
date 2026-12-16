import type { SVGProps } from "react";
import type { ThemePreference } from "../editor/index.ts";

type IconProps = SVGProps<SVGSVGElement>;

function SvgIcon({ children, ...rest }: IconProps) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function SelectIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M5 3l14 9-6.5 1.8L9 20z" />
    </SvgIcon>
  );
}

export function HelpIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8" />
      <path d="M12 16.8v.1" />
    </SvgIcon>
  );
}

export function DrawIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polygon points="5 7 15 4 20 14 9 19" />
      <circle cx="5" cy="7" r="1.5" fill="currentColor" />
      <circle cx="15" cy="4" r="1.5" fill="currentColor" />
      <circle cx="20" cy="14" r="1.5" fill="currentColor" />
      <circle cx="9" cy="19" r="1.5" fill="currentColor" />
    </SvgIcon>
  );
}

export function SketchIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M5 18C6 10 10 6 18 6" />
      <path d="M5 18h14" />
      <circle cx="5" cy="18" r="2" fill="currentColor" />
      <circle cx="18" cy="6" r="2" fill="currentColor" />
      <circle cx="19" cy="18" r="2" fill="currentColor" />
    </SvgIcon>
  );
}

export function BreaklineIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 20L20 4" />
      <path d="M5 5l5 5" />
      <path d="M14 14l5 5" />
    </SvgIcon>
  );
}

export function DeleteFaceIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M20 20H8l-5-5 10-10 8 8-5 7" />
      <path d="M9 11l6 6" />
    </SvgIcon>
  );
}

export function ExtrudeIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 20h10" />
      <path d="M4 20V12h10v8" strokeDasharray="2 2" />
      <path d="M9 12V4" />
      <path d="M6 7l3-3 3 3" />
    </SvgIcon>
  );
}

export function StrandIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M3 7c7 0 11 6 18 6" />
      <path d="M3 12c7 0 11 6 18 6" />
    </SvgIcon>
  );
}

export function ShapeIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 20V4h16" strokeDasharray="2 2" />
      <path d="M8 20v-6a6 6 0 0 1 6-6h6" />
      <circle cx="4" cy="4" r="1.5" fill="currentColor" />
    </SvgIcon>
  );
}

export function PanIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M12 2v20" />
      <path d="M2 12h20" />
      <path d="M9 5l3-3 3 3" />
      <path d="M9 19l3 3 3-3" />
      <path d="M5 9l-3 3 3 3" />
      <path d="M19 9l3 3-3 3" />
    </SvgIcon>
  );
}

export function UndoIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </SvgIcon>
  );
}

export function RedoIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </SvgIcon>
  );
}

export function FitIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 9V5a1 1 0 0 1 1-1h4" />
      <path d="M15 4h4a1 1 0 0 1 1 1v4" />
      <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
      <path d="M9 20H5a1 1 0 0 1-1-1v-4" />
      <rect x="8" y="8" width="8" height="8" rx="1" />
    </SvgIcon>
  );
}

export function ThemeSystemIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8" />
      <path d="M12 16v4" />
    </SvgIcon>
  );
}

export function ThemeLightIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="M4.93 4.93l1.41 1.41" />
      <path d="M17.66 17.66l1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="M6.34 17.66l-1.41 1.41" />
      <path d="M19.07 4.93l-1.41 1.41" />
    </SvgIcon>
  );
}

export function ThemeDarkIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </SvgIcon>
  );
}

export function ThemeIcon({ preference, ...props }: IconProps & { readonly preference: ThemePreference }) {
  switch (preference) {
    case "system":
      return <ThemeSystemIcon {...props} />;
    case "light":
      return <ThemeLightIcon {...props} />;
    case "dark":
      return <ThemeDarkIcon {...props} />;
  }
}

export function SaveIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M12 3v12" />
      <path d="M7 10l5 5 5-5" />
      <path d="M5 19h14" />
    </SvgIcon>
  );
}

export function LoadIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M12 15V3" />
      <path d="M7 8l5-5 5 5" />
      <path d="M5 19h14" />
    </SvgIcon>
  );
}

export function StampIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M9 12V9.5a4 4 0 1 1 6 0V12" />
      <path d="M5 12h14v4H5z" />
      <path d="M5 20h14" />
    </SvgIcon>
  );
}

export function ExportSvgIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M9.5 15.5l2-3 2 2 1.5-1.5 1.5 2.5" />
    </SvgIcon>
  );
}

export function ResetIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </SvgIcon>
  );
}

export function ClearIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 7h16" />
      <path d="M9 7V4h6v3" />
      <path d="M6 7l1 13h10l1-13" />
    </SvgIcon>
  );
}

export function InspectorToggleIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="18" x2="20" y2="18" />
      <circle cx="9" cy="6" r="2" fill="currentColor" />
      <circle cx="15" cy="12" r="2" fill="currentColor" />
      <circle cx="10" cy="18" r="2" fill="currentColor" />
    </SvgIcon>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M9 18l6-6-6-6" />
    </SvgIcon>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M6 9l6 6 6-6" />
    </SvgIcon>
  );
}

export function ChevronUpIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M18 15l-6-6-6 6" />
    </SvgIcon>
  );
}

export function MoreIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" />
    </SvgIcon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M18 6L6 18" />
      <path d="M6 6l12 12" />
    </SvgIcon>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </SvgIcon>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M10.6 5.1A9.7 9.7 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.9" />
      <path d="M6.2 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.6 9.6 0 0 0 4.9-1.3" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      <path d="M3 3l18 18" />
    </SvgIcon>
  );
}
