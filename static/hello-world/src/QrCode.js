import React, { useMemo } from 'react';
import { qrSvgData } from './qr.js';

/** Crisp, local SVG QR code for the technician web app URL (no external calls). */
export default function QrCode({ url, size = 120, label = 'Scan QR code to open the technician app' }) {
  const svg = useMemo(() => qrSvgData(url), [url]);
  if (!svg) return null;
  return (
    <div className="qr-box">
      <svg
        className="qr-svg"
        width={size}
        height={size}
        viewBox={`0 0 ${svg.size} ${svg.size}`}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges"
      >
        <rect width={svg.size} height={svg.size} fill="#FFFFFF" />
        <path d={svg.path} fill="#000000" />
      </svg>
      <span className="qr-caption">Scan on phone</span>
    </div>
  );
}
