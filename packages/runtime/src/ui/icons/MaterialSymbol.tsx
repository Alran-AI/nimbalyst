import React from 'react';

interface MaterialSymbolProps {
  icon: string;
  size?: number;
  fill?: boolean;
  weight?: number;
  grade?: number;
  opticalSize?: number;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}

// Custom SVG icons for icons not available in Material Symbols
const CUSTOM_ICONS: Record<string, (size: number, className: string) => React.ReactNode> = {
  // Alran Code: the Alran mark (assets/alran-icon.svg) drawn in the current color.
  'alran-code': (size, className) => (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="currentColor" className={className}>
      <path d="M256 110 L384 400 H327 L256 232 L185 400 H128 Z"/>
      <rect x="196" y="320" width="120" height="34" rx="6"/>
    </svg>
  ),
};

export function MaterialSymbol({
  icon,
  size = 20,
  fill = false,
  weight = 400,
  grade = 0,
  opticalSize = 24,
  className = '',
  title,
  style: customStyle
}: MaterialSymbolProps) {
  // Check if this is a custom icon
  const customIcon = CUSTOM_ICONS[icon];
  if (customIcon) {
    return <>{customIcon(size, className)}</>;
  }

  // Otherwise render as Material Symbol
  const style: React.CSSProperties = {
    fontSize: size,
    fontVariationSettings: `'FILL' ${fill ? 1 : 0}, 'wght' ${weight}, 'GRAD' ${grade}, 'opsz' ${opticalSize}`,
    ...customStyle
  };

  return (
    <span className={`material-symbols-outlined ${className}`} style={style} title={title}>
      {icon}
    </span>
  );
}
