import React, { useEffect, useRef } from 'react';
import {
  VISION_BRIGHT,
  VISION_DIM,
  VISION_EXPLORED,
  type AmbientLightLevel,
} from '@shared/etapa3-types.ts';

export interface GpuLightPoint {
  xPx: number;
  yPx: number;
  brightPx: number;
  dimPx: number;
  colorHex: string;
  shape?: 'radial' | 'cone' | 'beam';
  directionDeg?: number;
  coneAngleDeg?: number;
  beamWidthPx?: number;
  steadyBeam?: boolean;
}

interface WebGlLightingOverlayProps {
  widthPx: number;
  heightPx: number;
  gridCols: number;
  gridRows: number;
  gridSizePx: number;
  gridOffsetXPx: number;
  gridOffsetYPx: number;
  ambientLight: AmbientLightLevel;
  visionStates: Uint8Array | null; // null = omniscient GM view (no opaque fog shroud, subtle lighting only)
  gmAuditOverlay: boolean;
  lights: GpuLightPoint[];
  weatherKind: 'none' | 'snow' | 'mist';
  gpuQuality: 'ultra' | 'eco';
}

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  // Flip Y so (0,0) matches top-left pixel space
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_mapSize;
uniform vec2 u_gridOrigin;
uniform float u_cellSize;
uniform vec2 u_gridDims;
uniform sampler2D u_visionTex;
uniform int u_hasVisionMask;
uniform int u_gmAudit;
uniform int u_ambientMode; // 0=bright, 1=dim, 2=dark
uniform int u_lightCount;
uniform vec4 u_lights[16]; // xPx, yPx, brightPx, dimPx
uniform vec3 u_lightColors[16];
uniform vec4 u_lightShapes[16]; // x: 0=radial,1=cone,2=beam | y: dirRad | z: cosHalfAngle or halfWidthPx | w: flickerAmt
uniform int u_weather; // 0=none, 1=snow, 2=mist
uniform float u_time;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 px = v_uv * u_mapSize;

  // Compute grid UV inside [0..1] of the vision texture
  vec2 cellCoord = (px - u_gridOrigin) / max(1.0, u_cellSize);
  vec2 gridUv = clamp(cellCoord / max(vec2(1.0), u_gridDims), 0.0, 1.0);

  // Sample normalized R8 vision code: 0/255=unknown, 1/255=explored, 2/255=dim, 3/255=bright
  float rawVision = texture(u_visionTex, gridUv).r * 255.0;

  // Accumulate radial, directional cone (lantern / car headlight) & beam dynamic light contribution
  vec3 dynamicGlow = vec3(0.0);
  float glowStrength = 0.0;
  float waveFlicker = sin(u_time * 5.2) * cos(u_time * 3.1);

  for (int i = 0; i < 16; i++) {
    if (i >= u_lightCount) break;
    vec4 L = u_lights[i];
    vec4 S = u_lightShapes[i];
    float localFlicker = 1.0 + S.w * waveFlicker;
    vec2 delta = px - L.xy;
    float d = length(delta);
    float outerR = max(L.w, L.z + 1.0) * localFlicker;

    if (d < outerR) {
      float shapeMask = 1.0;
      vec2 dirVec = vec2(cos(S.y), sin(S.y));

      if (S.x > 0.5 && S.x < 1.5 && d > 8.0) {
        // Directional Cone (Bullseye Lantern, Car Headlight, Spotlight)
        float cosAng = dot(delta / max(0.001, d), dirVec);
        shapeMask = smoothstep(S.z - 0.06, min(0.999, S.z + 0.06), cosAng);
      } else if (S.x >= 1.5 && d > 8.0) {
        // Focused Linear Beam
        float proj = dot(delta, dirVec);
        float perp = abs(dot(delta, vec2(-dirVec.y, dirVec.x)));
        float forwardMask = smoothstep(-6.0, 4.0, proj);
        float widthMask = 1.0 - smoothstep(max(4.0, S.z * 0.7), max(8.0, S.z * 1.15), perp);
        shapeMask = forwardMask * widthMask;
      }

      if (shapeMask > 0.002) {
        float innerFactor = (1.0 - smoothstep(L.z * 0.68, outerR, d)) * shapeMask;
        dynamicGlow += u_lightColors[i] * innerFactor * 0.34;
        glowStrength = max(glowStrength, innerFactor);
      }
    }
  }

  vec3 shroudColor = vec3(0.03, 0.04, 0.07);
  float alpha = 0.0;

  if (u_hasVisionMask == 1) {
    // 3-State Vision Masking:
    // 0: Unknown (opaque dark), 1: Spatial Memory (cool desaturated slate), 2: Dim, 3: Bright
    float maxUnknownAlpha = (u_gmAudit == 1) ? 0.82 : 0.97;
    if (rawVision < 0.5) {
      alpha = maxUnknownAlpha;
    } else if (rawVision < 1.5) {
      // Spatial Memory: previously explored room, currently out of LoS/torch
      shroudColor = vec3(0.07, 0.10, 0.16);
      alpha = mix(maxUnknownAlpha, 0.64, rawVision - 0.5);
    } else if (rawVision < 2.5) {
      // Dim / Infravision
      shroudColor = vec3(0.06, 0.08, 0.14);
      alpha = 0.30 * (1.0 - glowStrength * 0.65);
    } else {
      // Bright visible area
      alpha = max(0.0, 0.06 - glowStrength * 0.06);
    }
  } else {
    // GM Omniscient View: subtle ambient atmosphere without hiding rooms
    if (u_ambientMode == 2) {
      alpha = 0.24 * (1.0 - glowStrength * 0.75);
    } else if (u_ambientMode == 1) {
      alpha = 0.12 * (1.0 - glowStrength * 0.65);
    }
  }

  // Subtle GPU Weather Particles (Snow / Mist) in visible cells
  vec3 weatherTint = vec3(0.0);
  float weatherAlpha = 0.0;
  if (u_weather == 1 && (u_hasVisionMask == 0 || rawVision >= 1.5)) {
    vec2 snowUv = floor((px + vec2(sin(u_time * 0.8 + px.y * 0.02) * 14.0, -u_time * 38.0)) / 18.0);
    float flake = step(0.965, hash12(snowUv));
    weatherTint = vec3(0.86, 0.93, 1.0);
    weatherAlpha = flake * 0.42 + 0.05;
  } else if (u_weather == 2 && (u_hasVisionMask == 0 || rawVision >= 1.5)) {
    float wave = 0.5 + 0.5 * sin(px.x * 0.012 + u_time * 0.5) * cos(px.y * 0.012 - u_time * 0.35);
    weatherTint = vec3(0.75, 0.80, 0.86);
    weatherAlpha = wave * 0.16;
  }

  vec3 finalRgb = shroudColor * alpha + dynamicGlow * (1.0 - alpha * 0.8) + weatherTint * weatherAlpha;
  float finalAlpha = clamp(alpha + length(dynamicGlow) * 0.35 + weatherAlpha * 0.5, 0.0, 0.98);

  outColor = vec4(finalRgb / max(0.001, finalAlpha), finalAlpha);
}
`;

function hexToRgbNormalized(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    const n = Number.parseInt(clean, 16);
    if (Number.isFinite(n)) {
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
  }
  return [0.98, 0.75, 0.14];
}

export function WebGlLightingOverlay({
  widthPx,
  heightPx,
  gridCols,
  gridRows,
  gridSizePx,
  gridOffsetXPx,
  gridOffsetYPx,
  ambientLight,
  visionStates,
  gmAuditOverlay,
  lights,
  weatherKind,
  gpuQuality,
}: WebGlLightingOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Render buffer scaled reasonably (max 1600px) so GPU fillrate stays tiny even on 4K maps
    const scale = Math.min(1, 1400 / Math.max(widthPx, heightPx, 1));
    const bufW = Math.max(64, Math.round(widthPx * scale));
    const bufH = Math.max(64, Math.round(heightPx * scale));
    if (canvas.width !== bufW || canvas.height !== bufH) {
      canvas.width = bufW;
      canvas.height = bufH;
    }

    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false });

    // Graceful 2D Canvas fallback when WebGL2 is unavailable or in Eco mode without shaders
    if (!gl) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, bufW, bufH);
      ctx.save();
      ctx.scale(scale, scale);

      if (visionStates) {
        for (let y = 0; y < gridRows; y++) {
          for (let x = 0; x < gridCols; x++) {
            const st = visionStates[y * gridCols + x] ?? 0;
            if (st === VISION_BRIGHT) continue;
            if (st === VISION_DIM) {
              ctx.fillStyle = 'rgba(12, 16, 28, 0.30)';
            } else if (st === VISION_EXPLORED) {
              ctx.fillStyle = 'rgba(15, 22, 36, 0.66)';
            } else {
              ctx.fillStyle = gmAuditOverlay
                ? 'rgba(8, 10, 16, 0.82)'
                : 'rgba(8, 10, 16, 0.96)';
            }
            ctx.fillRect(
              gridOffsetXPx + x * gridSizePx,
              gridOffsetYPx + y * gridSizePx,
              gridSizePx + 0.5,
              gridSizePx + 0.5
            );
          }
        }
      }
      ctx.restore();
      return;
    }

    const compileShader = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compileShader(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const safeCols = Math.max(1, gridCols);
    const safeRows = Math.max(1, gridRows);
    const uploadBytes =
      visionStates && visionStates.length === safeCols * safeRows
        ? visionStates
        : new Uint8Array(safeCols * safeRows).fill(VISION_BRIGHT);

    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      safeCols,
      safeRows,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      uploadBytes
    );

    const posLoc = gl.getAttribLocation(prog, 'a_pos');
    const uMapSize = gl.getUniformLocation(prog, 'u_mapSize');
    const uGridOrigin = gl.getUniformLocation(prog, 'u_gridOrigin');
    const uCellSize = gl.getUniformLocation(prog, 'u_cellSize');
    const uGridDims = gl.getUniformLocation(prog, 'u_gridDims');
    const uHasMask = gl.getUniformLocation(prog, 'u_hasVisionMask');
    const uGmAudit = gl.getUniformLocation(prog, 'u_gmAudit');
    const uAmbient = gl.getUniformLocation(prog, 'u_ambientMode');
    const uLightCount = gl.getUniformLocation(prog, 'u_lightCount');
    const uLights = gl.getUniformLocation(prog, 'u_lights');
    const uLightColors = gl.getUniformLocation(prog, 'u_lightColors');
    const uLightShapes = gl.getUniformLocation(prog, 'u_lightShapes');
    const uWeather = gl.getUniformLocation(prog, 'u_weather');
    const uTime = gl.getUniformLocation(prog, 'u_time');

    const cappedLights = lights.slice(0, 16);
    const lightVec4 = new Float32Array(16 * 4);
    const colorVec3 = new Float32Array(16 * 3);
    const shapeVec4 = new Float32Array(16 * 4);
    cappedLights.forEach((l, i) => {
      lightVec4[i * 4] = l.xPx;
      lightVec4[i * 4 + 1] = l.yPx;
      lightVec4[i * 4 + 2] = l.brightPx;
      lightVec4[i * 4 + 3] = l.dimPx;
      const [r, g, b] = hexToRgbNormalized(l.colorHex);
      colorVec3[i * 3] = r;
      colorVec3[i * 3 + 1] = g;
      colorVec3[i * 3 + 2] = b;

      const shapeCode = l.shape === 'cone' ? 1 : l.shape === 'beam' ? 2 : 0;
      const dirRad = ((l.directionDeg ?? 0) * Math.PI) / 180;
      const halfConeRad = (Math.max(6, Math.min(360, l.coneAngleDeg ?? 60)) * 0.5 * Math.PI) / 180;
      const paramZ =
        shapeCode === 1
          ? Math.cos(halfConeRad)
          : shapeCode === 2
            ? Math.max(8, (l.beamWidthPx ?? 50) * 0.5)
            : -1;
      shapeVec4[i * 4] = shapeCode;
      shapeVec4[i * 4 + 1] = dirRad;
      shapeVec4[i * 4 + 2] = paramZ;
      shapeVec4[i * 4 + 3] = l.steadyBeam ? 0.005 : 0.04;
    });

    const renderFrame = (timeSec: number) => {
      gl.viewport(0, 0, bufW, bufH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);

      gl.uniform2f(uMapSize, widthPx, heightPx);
      gl.uniform2f(uGridOrigin, gridOffsetXPx, gridOffsetYPx);
      gl.uniform1f(uCellSize, gridSizePx);
      gl.uniform2f(uGridDims, safeCols, safeRows);
      gl.uniform1i(uHasMask, visionStates ? 1 : 0);
      gl.uniform1i(uGmAudit, gmAuditOverlay ? 1 : 0);
      gl.uniform1i(
        uAmbient,
        ambientLight === 'bright' ? 0 : ambientLight === 'dim' ? 1 : 2
      );
      gl.uniform1i(uLightCount, cappedLights.length);
      gl.uniform4fv(uLights, lightVec4);
      gl.uniform3fv(uLightColors, colorVec3);
      gl.uniform4fv(uLightShapes, shapeVec4);
      gl.uniform1i(
        uWeather,
        gpuQuality === 'ultra'
          ? weatherKind === 'snow'
            ? 1
            : weatherKind === 'mist'
              ? 2
              : 0
          : 0
      );
      gl.uniform1f(uTime, timeSec);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    const shouldAnimate =
      gpuQuality === 'ultra' && (cappedLights.length > 0 || weatherKind !== 'none');

    let rafId = 0;
    const t0 = performance.now();

    if (shouldAnimate) {
      const tick = (now: number) => {
        if (!document.hidden) {
          renderFrame((now - t0) / 1000);
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } else {
      // Zero-idle-CPU/GPU single-shot render!
      renderFrame(0);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      gl.deleteTexture(tex);
      gl.deleteBuffer(quadBuf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [
    widthPx,
    heightPx,
    gridCols,
    gridRows,
    gridSizePx,
    gridOffsetXPx,
    gridOffsetYPx,
    ambientLight,
    visionStates,
    gmAuditOverlay,
    lights,
    weatherKind,
    gpuQuality,
  ]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        pointerEvents: 'none',
        zIndex: 20,
      }}
    />
  );
}
