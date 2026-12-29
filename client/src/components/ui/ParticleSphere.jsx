import React, { useRef, useEffect } from 'react';
import { cn } from '@/lib/utils';

/**
 * ParticleSphere – lightweight HTML5 canvas rotating 3D-projection particle sphere.
 * Props: { className?, status } where status shifts particle hue.
 */
export function ParticleSphere({ className, status = 'idle' }) {
  const canvasRef = useRef(null);
  const rafRef = useRef(null);

  const STATUS_COLORS = {
    idle: { h: 190, s: 60, l: 50 },   // cool cyan
    active: { h: 180, s: 70, l: 55 },  // brighter cyan
    success: { h: 150, s: 90, l: 50 }, // emerald
    error: { h: 340, s: 80, l: 55 },   // rose
  };

  const prefersReducedMotion =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    let width = rect.width || 280;
    let height = rect.height || 280;
    const minDim = Math.min(width, height);
    const radiusScale = minDim >= 96 ? 100 : minDim * 0.38;
    const dotScale = minDim >= 96 ? 1 : Math.max(0.45, minDim / 96);

    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);
    ctx.translate(width / 2, height / 2);

    // Fibonacci lattice points
    const count = 120;
    const phi = Math.PI * (3 - Math.sqrt(5));
    const points = [];
    for (let i = 0; i < count; i++) {
      const y = 1 - (i / (count - 1)) * 2;
      const radius = Math.sqrt(1 - y * y);
      const theta = phi * i;
      points.push({
        x: radius * Math.cos(theta),
        y: radius * Math.sin(theta),
        z: y,
      });
    }

    let angleX = 0;
    let angleY = 0;

    const getColor = (statusKey, depth) => {
      const { h, s, l } = STATUS_COLORS[statusKey] || STATUS_COLORS.idle;
      const depthL = l + depth * 20;
      return `hsla(${h}, ${s}%, ${Math.min(90, depthL)}%, ${0.4 + depth * 0.6})`;
    };

    const draw = () => {
      if (!prefersReducedMotion) {
        angleX += 0.006;
        angleY += 0.004;
      }

      const cosX = Math.cos(angleX);
      const sinX = Math.sin(angleX);
      const cosY = Math.cos(angleY);
      const sinY = Math.sin(angleY);

      // Project points and sort by depth for painter's algorithm
      const projected = points.map((p) => {
        let x = p.x;
        let y = p.y;
        let z = p.z;

        // Rotate around Y first
        const x1 = x * cosY + z * sinY;
        const z1 = -x * sinY + z * cosY;

        // Then rotate around X
        const y2 = y * cosX - z1 * sinX;
        const z2 = y * sinX + z1 * cosX;

        // Simple perspective
        const focal = 400;
        const scale = focal / (focal + z2 * 180);

        return {
          x: x1 * scale * radiusScale,
          y: y2 * scale * radiusScale,
          z: z2,
          scale,
        };
      });

      // Sort by z (far to near) for correct occlusion
      projected.sort((a, b) => a.z - b.z);

      ctx.clearRect(-width / 2, -height / 2, width, height);

      projected.forEach((p) => {
        const size = (1.4 + p.scale * 1.6) * dotScale;
        const color = getColor(status, p.z);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
        ctx.fill();
      });

      if (!prefersReducedMotion) {
        rafRef.current = requestAnimationFrame(draw);
      }
    };

    draw();

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [status, prefersReducedMotion]);

  return (
    <canvas
      ref={canvasRef}
      className={cn('block', className)}
    />
  );
}
