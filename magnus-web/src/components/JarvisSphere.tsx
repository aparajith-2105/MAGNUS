import React, { useEffect, useRef } from 'react';

export type MagnusMode = 'IDLE' | 'LISTENING' | 'THINKING' | 'SPEAKING';

interface JarvisSphereProps {
  mode: MagnusMode;
}

interface Node3D {
  theta: number;
  phi: number;
  radius: number;
  size: number;
  speed: number;
  phase: number;
}

interface Spark {
  ringIndex: number;
  angle: number;
  speed: number;
  length: number;
}

export const JarvisSphere: React.FC<JarvisSphereProps> = ({ mode }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modeRef = useRef<MagnusMode>(mode);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number;
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const mouse = { x: 0, y: 0, targetX: 0, targetY: 0 };

    const handleResize = () => {
      if (!canvas) return;
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };

    const handleMouseMove = (e: MouseEvent) => {
      mouse.targetX = (e.clientX / width - 0.5) * 2;
      mouse.targetY = (e.clientY / height - 0.5) * 2;
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('mousemove', handleMouseMove);

    // 48 spatial golden constellation nodes
    const nodes: Node3D[] = Array.from({ length: 48 }, (_, i) => {
      const goldenRatio = (1 + Math.sqrt(5)) / 2;
      const theta = (2 * Math.PI * i) / goldenRatio;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / 48);
      return {
        theta,
        phi,
        radius: 175 + (i % 4) * 26,
        size: i % 5 === 0 ? 2.8 : 1.8,
        speed: 0.0018 + (i % 3) * 0.0006,
        phase: i * 0.4,
      };
    });

    // Orbital ring configurations (wide 3D tilted solid & dashed golden rings)
    const rings = [
      { rx: 290, ry: 95, tiltZ: -0.32, tiltX: 0.28, dashed: false, alpha: 0.42, width: 1.25 },
      { rx: 255, ry: 82, tiltZ: 0.36, tiltX: -0.24, dashed: true, alpha: 0.36, width: 1.1 },
      { rx: 325, ry: 108, tiltZ: 0.14, tiltX: 0.42, dashed: true, alpha: 0.24, width: 1.0 },
      { rx: 215, ry: 72, tiltZ: -0.52, tiltX: -0.18, dashed: false, alpha: 0.3, width: 1.0 },
    ];

    // Gliding golden sparks along the orbital rings
    const sparks: Spark[] = [
      { ringIndex: 0, angle: 0.4, speed: 0.016, length: 0.35 },
      { ringIndex: 0, angle: 3.6, speed: 0.016, length: 0.28 },
      { ringIndex: 1, angle: 1.8, speed: -0.019, length: 0.32 },
      { ringIndex: 2, angle: 5.1, speed: 0.013, length: 0.38 },
      { ringIndex: 3, angle: 2.5, speed: -0.022, length: 0.26 },
    ];

    let time = 0;
    let waveRadius = 0;

    const project3D = (x: number, y: number, z: number, rotX: number, rotY: number) => {
      // Rotate around Y
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const x1 = x * cosY - z * sinY;
      const z1 = z * cosY + x * sinY;

      // Rotate around X
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);
      const y2 = y * cosX - z1 * sinX;
      const z2 = z1 * cosX + y * sinX;

      const fov = 720;
      const scale = fov / (fov + z2);
      return {
        x: x1 * scale,
        y: y2 * scale,
        z: z2,
        scale,
      };
    };

    const render = () => {
      const currentMode = modeRef.current;
      const speedMult =
        currentMode === 'THINKING' ? 2.6 : currentMode === 'SPEAKING' ? 1.45 : currentMode === 'LISTENING' ? 1.25 : 1.0;

      time += 0.012 * speedMult;
      mouse.x += (mouse.targetX - mouse.x) * 0.06;
      mouse.y += (mouse.targetY - mouse.y) * 0.06;

      ctx.clearRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height * 0.44;
      const baseScale = Math.min(width, height) / 860;
      const responsiveScale = Math.max(0.68, Math.min(1.22, baseScale));

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(responsiveScale, responsiveScale);

      // 1. Acoustic wave ripples ONLY during LISTENING or SPEAKING
      if (currentMode === 'LISTENING' || currentMode === 'SPEAKING') {
        waveRadius = (waveRadius + (currentMode === 'SPEAKING' ? 2.4 : 1.5)) % 240;
        for (let w = 0; w < 2; w++) {
          const r = ((waveRadius + w * 120) % 240) + 45;
          const alpha = Math.max(0, (1 - (r - 45) / 240) * 0.28);
          ctx.beginPath();
          ctx.arc(0, 0, r, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(245, 166, 35, ${alpha})`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }

      // 2. Warm radial-glowing golden-white center sun core
      const pulse = 1 + Math.sin(time * 2.2) * (currentMode === 'SPEAKING' ? 0.12 : 0.045);
      const outerGlow = ctx.createRadialGradient(0, 0, 4, 0, 0, 175 * pulse);
      outerGlow.addColorStop(0, 'rgba(255, 250, 235, 0.96)');
      outerGlow.addColorStop(0.16, 'rgba(255, 214, 120, 0.72)');
      outerGlow.addColorStop(0.42, 'rgba(229, 169, 60, 0.26)');
      outerGlow.addColorStop(0.75, 'rgba(245, 166, 35, 0.06)');
      outerGlow.addColorStop(1, 'rgba(8, 9, 12, 0)');

      ctx.fillStyle = outerGlow;
      ctx.beginPath();
      ctx.arc(0, 0, 175 * pulse, 0, Math.PI * 2);
      ctx.fill();

      // Inner bright core disc
      const coreDisc = ctx.createRadialGradient(0, 0, 0, 0, 0, 32 * pulse);
      coreDisc.addColorStop(0, '#FFFFFF');
      coreDisc.addColorStop(0.55, '#FFF3D1');
      coreDisc.addColorStop(1, 'rgba(245, 166, 35, 0)');
      ctx.fillStyle = coreDisc;
      ctx.beginPath();
      ctx.arc(0, 0, 32 * pulse, 0, Math.PI * 2);
      ctx.fill();

      // 3. Tilted solid & dashed golden orbital rings
      rings.forEach((ring, idx) => {
        ctx.save();
        const parallaxTiltZ = ring.tiltZ + mouse.x * 0.14 + Math.sin(time * 0.4 + idx) * 0.03;
        const parallaxTiltY = 1 + mouse.y * 0.16;
        ctx.rotate(parallaxTiltZ);
        ctx.scale(1, parallaxTiltY);

        ctx.beginPath();
        ctx.ellipse(0, 0, ring.rx, ring.ry, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(245, 166, 35, ${ring.alpha})`;
        ctx.lineWidth = ring.width;
        if (ring.dashed) {
          ctx.setLineDash([5, 8]);
          ctx.lineDashOffset = -time * 24 * (idx % 2 === 0 ? 1 : -1);
        } else {
          ctx.setLineDash([]);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Draw gliding sparks assigned to this ring
        sparks
          .filter((s) => s.ringIndex === idx)
          .forEach((spark) => {
            spark.angle += spark.speed * speedMult;
            const steps = 16;
            for (let s = 0; s < steps; s++) {
              const t0 = spark.angle - (s / steps) * spark.length;
              const t1 = spark.angle - ((s + 1) / steps) * spark.length;
              const x0 = Math.cos(t0) * ring.rx;
              const y0 = Math.sin(t0) * ring.ry;
              const x1 = Math.cos(t1) * ring.rx;
              const y1 = Math.sin(t1) * ring.ry;

              ctx.beginPath();
              ctx.moveTo(x0, y0);
              ctx.lineTo(x1, y1);
              ctx.strokeStyle = `rgba(255, 232, 168, ${(1 - s / steps) * 0.9})`;
              ctx.lineWidth = 2.4 * (1 - s / steps) + 0.6;
              ctx.stroke();
            }

            // Bright spark head
            const hx = Math.cos(spark.angle) * ring.rx;
            const hy = Math.sin(spark.angle) * ring.ry;
            ctx.beginPath();
            ctx.arc(hx, hy, 2.6, 0, Math.PI * 2);
            ctx.fillStyle = '#FFFDF5';
            ctx.fill();
          });

        ctx.restore();
      });

      // 4. Project 3D outer golden nodes & proximity light filaments
      const projected = nodes
        .map((node) => {
          const theta = node.theta + time * 0.38;
          const x = node.radius * Math.sin(node.phi) * Math.cos(theta);
          const y = node.radius * Math.cos(node.phi) * 0.72;
          const z = node.radius * Math.sin(node.phi) * Math.sin(theta);
          const p = project3D(x, y, z, mouse.y * 0.35, mouse.x * 0.45);
          return { ...p, size: node.size, phase: node.phase };
        })
        .sort((a, b) => b.z - a.z);

      // Proximity filaments between nearby front nodes
      for (let i = 0; i < projected.length; i++) {
        for (let j = i + 1; j < projected.length; j++) {
          const dx = projected[i].x - projected[j].x;
          const dy = projected[i].y - projected[j].y;
          const dist = Math.hypot(dx, dy);
          if (dist < 88) {
            const depthFade = projected[i].z < 40 && projected[j].z < 40 ? 1 : 0.35;
            const alpha = (1 - dist / 88) * 0.26 * depthFade;
            ctx.beginPath();
            ctx.moveTo(projected[i].x, projected[i].y);
            ctx.lineTo(projected[j].x, projected[j].y);
            ctx.strokeStyle = `rgba(245, 166, 35, ${alpha})`;
            ctx.lineWidth = 0.85;
            ctx.stroke();
          }
        }
      }

      // Draw glowing cream-gold nodes
      projected.forEach((p) => {
        const isFront = p.z < 0;
        const alpha = isFront ? 0.92 : 0.32;
        const r = p.size * p.scale;

        if (isFront) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * 3.2, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(245, 166, 35, 0.16)';
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isFront ? `rgba(255, 241, 204, ${alpha})` : `rgba(229, 169, 60, ${alpha})`;
        ctx.fill();
      });

      ctx.restore();
      animationFrameId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('mousemove', handleMouseMove);
    };
  }, []);

  return <canvas ref={canvasRef} className="fixed inset-0 w-full h-full pointer-events-none z-0" />;
};