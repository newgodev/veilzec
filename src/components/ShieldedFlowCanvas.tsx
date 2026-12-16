import React, { useEffect, useRef } from 'react';
import type { SplitTicketLeg } from '../lib/intentsEngine';

interface Props {
  legs: SplitTicketLeg[];
  activePhase: 'idle' | 'quoted' | 'dispatched';
  privacyScore: number;
  shieldedZec: number;
}

/**
 * 100% Pure Code 2D HTML5 Canvas visualizer showing how VeilZec breaks
 * ZEC -> BNB Chain linkability via NoirWallet shielded notes, standardized
 * denomination split tickets, 1Click intent solvers, and cold-wallet BNB gas seeding.
 */
export const ShieldedFlowCanvas: React.FC<Props> = ({
  legs,
  activePhase,
  privacyScore,
  shieldedZec,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let tick = 0;

    const draw = () => {
      tick += 0.018;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || 880;
      const h = canvas.clientHeight || 250;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Background obsidian grid
      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(244, 183, 40, 0.06)';
      ctx.lineWidth = 1;
      for (let gx = 0; gx < w; gx += 32) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      for (let gy = 0; gy < h; gy += 32) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      const nodes = [
        { x: w * 0.13, y: h * 0.5, label: 'Orchard Pool', sub: `${shieldedZec.toFixed(2)} ZEC Shielded`, color: '#f4b728' },
        { x: w * 0.37, y: h * 0.5, label: 'NoirWallet SDK', sub: 'fundingSource: shielded', color: '#fbbf24' },
        { x: w * 0.63, y: h * 0.5, label: '1Click Intents', sub: `${legs.length} Split Ticket(s)`, color: '#38bdf8' },
        { x: w * 0.87, y: h * 0.5, label: 'Fresh BSC EOA', sub: `Privacy ${privacyScore}/100`, color: '#10b981' },
      ];

      // Draw multi-lane shielded bezier paths between stage 2 -> 3 -> 4
      const laneCount = Math.min(Math.max(legs.length, 1), 4);
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const lanes = i >= 1 ? laneCount : 1;
        for (let l = 0; l < lanes; l++) {
          const offset = lanes === 1 ? 0 : ((l / (lanes - 1)) - 0.5) * 84;
          const leg = legs[l];
          const isGas = leg?.role === 'gas-seed';
          const stroke =
            activePhase === 'dispatched'
              ? isGas
                ? 'rgba(244, 183, 40, 0.72)'
                : 'rgba(16, 185, 129, 0.72)'
              : activePhase === 'quoted'
                ? 'rgba(56, 189, 248, 0.55)'
                : 'rgba(148, 163, 184, 0.28)';

          ctx.strokeStyle = stroke;
          ctx.lineWidth = isGas ? 2.2 : 1.75;
          ctx.beginPath();
          ctx.moveTo(a.x + 56, a.y);
          ctx.bezierCurveTo(
            (a.x + b.x) / 2,
            a.y + offset,
            (a.x + b.x) / 2,
            b.y + offset,
            b.x - 56,
            b.y,
          );
          ctx.stroke();

          // Animated shielded note orb along bezier
          const speed = activePhase === 'dispatched' ? 0.52 : activePhase === 'quoted' ? 0.32 : 0.16;
          const t = (tick * speed + i * 0.27 + l * 0.19) % 1;
          const inv = 1 - t;
          const x0 = a.x + 56;
          const y0 = a.y;
          const cx1 = (a.x + b.x) / 2;
          const cy1 = a.y + offset;
          const cx2 = (a.x + b.x) / 2;
          const cy2 = b.y + offset;
          const x3 = b.x - 56;
          const y3 = b.y;
          const px = inv ** 3 * x0 + 3 * inv ** 2 * t * cx1 + 3 * inv * t ** 2 * cx2 + t ** 3 * x3;
          const py = inv ** 3 * y0 + 3 * inv ** 2 * t * cy1 + 3 * inv * t ** 2 * cy2 + t ** 3 * y3;

          ctx.fillStyle = isGas ? '#f4b728' : i === 2 ? '#10b981' : '#38bdf8';
          ctx.beginPath();
          ctx.arc(px, py, 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Draw stage cards
      for (const n of nodes) {
        const bw = 118;
        const bh = 68;
        ctx.fillStyle = '#111827';
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(n.x - bw / 2, n.y - bh / 2, bw, bh, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 12px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(n.label, n.x, n.y - 6);

        ctx.fillStyle = n.color;
        ctx.font = '600 10.5px ui-monospace, SFMono-Regular, monospace';
        ctx.fillText(n.sub, n.x, n.y + 14);
      }

      // Top-left status badge
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.strokeStyle = 'rgba(244, 183, 40, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(14, 12, 235, 26, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f4b728';
      ctx.font = '700 11px ui-monospace, monospace';
      ctx.textAlign = 'left';
      const stateLabel =
        activePhase === 'dispatched'
          ? 'SHIELDED ZEC -> BSC DISPATCHED'
          : activePhase === 'quoted'
            ? 'LIVE 1CLICK ROUTE QUOTED'
            : 'SHIELDED PIPELINE STANDBY';
      ctx.fillText(`● ${stateLabel}`, 24, 29);

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [legs, activePhase, privacyScore, shieldedZec]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: '100%', height: 240, borderRadius: 14, display: 'block', border: '1px solid #1f2937' }}
    />
  );
};
