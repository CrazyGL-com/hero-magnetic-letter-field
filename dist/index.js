import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import * as React from 'react';
import CrazyGLWrapper, { useHeroAnimationFrame, loadGoogleFont, useHeroReady, } from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Magnetic Letter Field

   Every character of the headline is rendered as its own <span> in the DOM.
   On each rAF tick we run a tiny rigid-body sim per letter:

      • Each letter has a REST POSITION (its layout-anchored x/y), a current
        OFFSET (dx, dy, dRot), a VELOCITY (vx, vy, vRot), and a SPRING that
        pulls the offset back toward (0, 0, 0).
      • The cursor exerts a force on every letter inside `magneticRadius`,
        falling off as 1/(d² + ε²) (Plummer-softened so it never blows up).
        Sign = REPEL or ATTRACT, set by the customizer.
      • The cursor also imparts a small ROTATION torque so the letter visibly
        tilts toward (or away from) the cursor — "iron filing leaning toward
        the pole."
      • Closest-letter-wins WORD HOVER: the word containing the letter that's
        nearest to the cursor (in screen space) gets:
            – an extra upward force on every letter in that word (so the word
              "floats" off the baseline like filings rising from a sheet);
            – an accent color swap.
        We resolve "closest" with a hysteresis margin so adjacent words don't
        flicker as the cursor crosses the gap.

   Physics statement
     • Per-letter spring: ODE is the standard damped harmonic oscillator
           x'' = -k(x - 0) - c x'
       with c = 2·ζ·ω (we use ζ ≈ 0.7 for a tight, organic settle — one tiny
       overshoot then home). Integrated semi-implicitly so it's stable at
       any springStiffness setting the slider exposes.
     • Magnetic displacement model: rather than injecting a raw 1/r² force
       (which a stiff spring instantly cancels into invisible sub-pixel
       motion), the cursor defines a TARGET OFFSET per letter and the spring
       tracks it: target = sign · r̂ · MAX_DISP · falloff², where
       falloff = 1 − |r|/radius (bounded 1→0 across the field, so no singular
       blowup). The spring is then driven by k·(target − offset). This yields
       a predictable, visible steady-state displacement and a clean damped
       settle when the cursor leaves.
     • Rotation: torque = sign · clamp(dx_to_cursor / radius) · maxTilt.
       It's not a physically derived torque (letters aren't rigid bars with
       inertia tensors), but it produces the visual cue we want without
       coupling to the linear sim.
     • Reduced motion: every letter stays at its rest position; no force is
       applied; the word-hover accent color is also disabled (because the
       hover read depends on motion).

   Coordinate spaces
     • cssPx       — CSS pixels relative to the hero root's bounding rect.
                      All magnetic math lives here. Origin top-left.
     • input.x/y   — wrapper unified input in 0..1 over hero bounds. We map
                      to cssPx via (input.x * heroW, input.y * heroH).
     • restX/restY — each letter's center in cssPx, measured from its DOM
                      bounding rect (rel to heading container).
     • dx, dy      — per-letter offset applied via `translate3d(dx, dy, 0)`.
                      Letter's visible center = restX + dx (still cssPx).

   References
     • Damped harmonic oscillator — Wikipedia / Marion & Thornton.
     • Plummer softening — N-body astrophysics standard; identical formulation
       used in hero-gravitational-particles and hero-add-to-cart-gravity in
       this repo.
     • Closest-letter-with-hysteresis pattern — borrowed from drag-snap UIs
       to avoid flicker at word boundaries.

   Performance notes
     • Pure CSS transforms, no canvas, no shader, no Three.js. The hero is
       basically a few hundred <span>s with `will-change: transform` and a
       single rAF loop mutating their inline transforms.
     • Per-letter state is allocated ONCE on heading change, mutated in place
       in the rAF callback. Zero per-frame allocations.
     • Rest positions are measured lazily — once after layout settles and
       whenever heading text / font / weight / size change.
   ───────────────────────────────────────────────────────────────────────── */
const RESERVED_HEADING_FONTS = new Set(['Inherit']);
const GRADIENT_PRESETS = {
    'warm-cream': (bg) => `radial-gradient(120% 80% at 50% 110%, color-mix(in srgb, ${bg} 100%, #ffe9d8 20%) 0%, ${bg} 50%, color-mix(in srgb, ${bg} 88%, #d0c5b2 12%) 100%)`,
    'cool-mist': (bg) => `radial-gradient(120% 80% at 50% 110%, color-mix(in srgb, ${bg} 100%, #d7e8f5 22%) 0%, ${bg} 55%, color-mix(in srgb, ${bg} 92%, #b8c5d2 8%) 100%)`,
    'pale-lavender': (bg) => `radial-gradient(120% 80% at 50% 110%, color-mix(in srgb, ${bg} 100%, #e6dcf4 22%) 0%, ${bg} 55%, color-mix(in srgb, ${bg} 92%, #c7b6e0 10%) 100%)`,
    'dark-studio': (bg) => `radial-gradient(100% 70% at 50% 30%, color-mix(in srgb, ${bg} 100%, #ffffff 6%) 0%, ${bg} 60%, color-mix(in srgb, ${bg} 80%, #000000 30%) 100%)`,
    none: (bg) => bg,
};
function MagneticLetterFieldInner(props) {
    const { size, input, reducedMotion, rootRef, 
    // Content
    heading = 'Make every\nword magnetic.', subheading = 'Move your cursor across the headline — each letter is its own little particle, pulled, tilted, and lifted by an invisible field.', 
    // CTA
    ctaLabel = 'Try it yourself', onCTAClick = '', 
    // Magnetism
    magneticStrength = 1, magneticRadius = 180, repelOrAttract = 'repel', maxTiltDegrees = 12, 
    // Spring
    springStiffness = 1, 
    // Word float
    wordFloatStrength = 0.8, 
    // Appearance
    textColor = '#111324', accentColor = '#5b6cff', headingFontWeight = '800', 
    // Background
    bgColor = '#f5f3ee', bgGradient = 'warm-cream', transparentBackground = false, 
    // Typography
    headingFontFamily = 'Plus Jakarta Sans', } = props;
    useHeroReady(props);
    // Best-effort google font load — wrapper already loads `headingFontFamily`
    // but we call once more so the font is requested even when the user is on
    // the heading branch from a fresh mount.
    React.useEffect(() => {
        if (headingFontFamily && !RESERVED_HEADING_FONTS.has(headingFontFamily)) {
            loadGoogleFont(headingFontFamily, { weights: ['400', '500', '600', '700', '800', '900'] });
        }
    }, [headingFontFamily]);
    const resolvedFont = headingFontFamily && !RESERVED_HEADING_FONTS.has(headingFontFamily)
        ? `"${headingFontFamily}", system-ui, -apple-system, Segoe UI, Roboto, sans-serif`
        : 'inherit';
    const gradient = (GRADIENT_PRESETS[bgGradient] ?? GRADIENT_PRESETS['warm-cream'])(bgColor);
    const stageStyle = transparentBackground
        ? { background: 'transparent' }
        : { background: gradient };
    // Memoised so the object reference is stable across renders. The inner
    // MagneticHeading uses this in a useLayoutEffect dep; a fresh literal
    // every render would re-fire `measureRest()` on every pointer-move,
    // which writes `translate3d(0,0,0)` to every letter and snaps them all
    // back to rest — exactly the "animation restarts from scratch" bug.
    const rootCssVars = React.useMemo(() => ({
        ['--mlf-font']: resolvedFont,
        ['--mlf-weight']: String(headingFontWeight),
        ['--mlf-text-color']: textColor,
        ['--mlf-accent-color']: accentColor,
    }), [resolvedFont, headingFontWeight, textColor, accentColor]);
    return (_jsxs(_Fragment, { children: [_jsx("crazygl-stage", { style: stageStyle, children: _jsx("div", { className: "mlf-bg", "aria-hidden": "true" }) }), _jsx(MagneticHeading, { rootRef: rootRef, size: size, input: input, reducedMotion: reducedMotion, rootCssVars: rootCssVars, heading: String(heading ?? ''), subheading: String(subheading ?? ''), ctaLabel: ctaLabel, onCTAClick: onCTAClick, magneticStrength: Number(magneticStrength), magneticRadius: Number(magneticRadius), repel: repelOrAttract !== 'attract', maxTilt: Number(maxTiltDegrees), springStiffness: Number(springStiffness), wordFloatStrength: Number(wordFloatStrength), accentColor: accentColor })] }));
}
function parseHeading(text) {
    const lines = [];
    const letters = [];
    const lineStrings = text.split(/\r?\n/);
    let globalWordCounter = 0;
    for (let li = 0; li < lineStrings.length; li++) {
        const wordsRaw = lineStrings[li].split(/\s+/).filter((w) => w.length > 0);
        const lineWords = [];
        for (let wi = 0; wi < wordsRaw.length; wi++) {
            const word = wordsRaw[wi];
            const chars = Array.from(word);
            const letterStart = letters.length;
            for (let ci = 0; ci < chars.length; ci++) {
                letters.push({
                    char: chars[ci],
                    lineIndex: li,
                    wordIndex: globalWordCounter,
                    indexInWord: ci,
                });
            }
            lineWords.push({
                globalWordIndex: globalWordCounter,
                chars,
                letterStartIndex: letterStart,
            });
            globalWordCounter++;
        }
        lines.push({ words: lineWords });
    }
    return { letters, lines };
}
function makeClickHandler(prop) {
    return (e) => {
        if (typeof prop === 'function') {
            e.preventDefault();
            prop(e);
            return;
        }
        if (typeof prop === 'string' && prop.length > 0) {
            e.preventDefault();
            if (typeof window !== 'undefined')
                window.location.href = prop;
            return;
        }
    };
}
function MagneticHeading(props) {
    const { rootRef, size, input, reducedMotion, rootCssVars, heading, subheading, ctaLabel, onCTAClick, magneticStrength, magneticRadius, repel, maxTilt, springStiffness, wordFloatStrength, } = props;
    const parsed = React.useMemo(() => parseHeading(heading), [heading]);
    const headingRef = React.useRef(null);
    const letterRefs = React.useRef([]);
    const stateRef = React.useRef([]);
    const wordsRef = React.useRef([]);
    const hoveredWordRef = React.useRef(-1);
    const measuredVersionRef = React.useRef(0);
    // Re-allocate state array on heading change. Initialize neutral.
    React.useLayoutEffect(() => {
        const n = parsed.letters.length;
        const arr = new Array(n);
        for (let i = 0; i < n; i++) {
            arr[i] = {
                el: null,
                wordIndex: parsed.letters[i].wordIndex,
                lineIndex: parsed.letters[i].lineIndex,
                restX: 0,
                restY: 0,
                dx: 0,
                dy: 0,
                dRot: 0,
                vx: 0,
                vy: 0,
                vRot: 0,
            };
        }
        stateRef.current = arr;
        letterRefs.current = new Array(n).fill(null);
        // Reset measurement so the next frame re-reads layout.
        measuredVersionRef.current = 0;
        hoveredWordRef.current = -1;
    }, [parsed]);
    // Measure rest positions. Runs after layout settles, on:
    //   - heading change (state allocates fresh; re-measure)
    //   - canvas resize (font size + line breaks may shift)
    //   - font load (text reflows once webfont arrives)
    const measureRest = React.useCallback(() => {
        const headingEl = headingRef.current;
        if (!headingEl)
            return;
        const containerRect = headingEl.getBoundingClientRect();
        const arr = stateRef.current;
        for (let i = 0; i < arr.length; i++) {
            const s = arr[i];
            const el = letterRefs.current[i];
            if (!el)
                continue;
            s.el = el;
            // Reset the transform on the element so getBoundingClientRect()
            // returns the rest position regardless of the current offset.
            el.style.transform = 'translate3d(0,0,0)';
            const r = el.getBoundingClientRect();
            s.restX = r.left - containerRect.left + r.width * 0.5;
            s.restY = r.top - containerRect.top + r.height * 0.5;
        }
        // Build word bounding boxes from rest positions.
        const lineCount = parsed.lines.length;
        const allWords = [];
        for (let li = 0; li < lineCount; li++) {
            const lineWords = parsed.lines[li].words;
            for (let wi = 0; wi < lineWords.length; wi++) {
                const w = lineWords[wi];
                const idxs = [];
                for (let ci = 0; ci < w.chars.length; ci++) {
                    idxs.push(w.letterStartIndex + ci);
                }
                let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
                for (const idx of idxs) {
                    const s = arr[idx];
                    if (!s)
                        continue;
                    if (s.restX < minX)
                        minX = s.restX;
                    if (s.restX > maxX)
                        maxX = s.restX;
                    if (s.restY < minY)
                        minY = s.restY;
                    if (s.restY > maxY)
                        maxY = s.restY;
                }
                if (idxs.length === 0 || !isFinite(minX))
                    continue;
                const cx = (minX + maxX) * 0.5;
                const cy = (minY + maxY) * 0.5;
                allWords.push({
                    lineIndex: li,
                    wordIndex: w.globalWordIndex,
                    letterIndices: idxs,
                    cx,
                    cy,
                    halfW: Math.max(20, (maxX - minX) * 0.5 + 16),
                    halfH: Math.max(20, (maxY - minY) * 0.5 + 12),
                });
            }
        }
        wordsRef.current = allWords;
        measuredVersionRef.current++;
    }, [parsed]);
    // Re-measure on layout-relevant changes. We use a tiny debounce via rAF
    // to coalesce a font load + a resize that often fire back-to-back.
    React.useLayoutEffect(() => {
        measureRest();
        // Catch the webfont's reflow.
        let raf1 = 0, raf2 = 0;
        raf1 = requestAnimationFrame(() => {
            measureRest();
            raf2 = requestAnimationFrame(measureRest);
        });
        // Also re-measure on font load completion (document.fonts).
        const fonts = typeof document !== 'undefined' ? document.fonts : null;
        const onFontReady = () => measureRest();
        if (fonts && fonts.ready) {
            fonts.ready.then(onFontReady).catch(() => { });
        }
        return () => {
            cancelAnimationFrame(raf1);
            cancelAnimationFrame(raf2);
        };
        // We intentionally exclude `props.rootCssVars` — it's now memoised
        // upstream, but font family / weight changes still re-trigger the
        // `document.fonts.ready` listener above which re-measures cleanly.
    }, [measureRest, size.width, size.height]);
    // Pointer position on the heading element (cssPx relative to its bounding
    // rect). We derive this from `input.x/y` (0..1 over hero bounds) by
    // converting back to absolute coords, then subtracting the heading's
    // rect. We do this each frame inside the rAF (rather than via state) so
    // the cost is amortized and never triggers a render.
    useHeroAnimationFrame(rootRef, ({ delta }) => {
        const arr = stateRef.current;
        const words = wordsRef.current;
        const headingEl = headingRef.current;
        const heroEl = rootRef.current;
        if (!headingEl || !heroEl || arr.length === 0)
            return;
        const dt = Math.min(0.05, Math.max(0.001, delta));
        // Resolve pointer position in heading-local cssPx.
        // input.x/y is 0..1 over the hero rect → multiply by hero size, then
        // shift into heading-local coords.
        const heroRect = heroEl.getBoundingClientRect();
        const headRect = headingEl.getBoundingClientRect();
        const px = input.x * heroRect.width + heroRect.left - headRect.left;
        const py = input.y * heroRect.height + heroRect.top - headRect.top;
        const pointerActive = input.active && !reducedMotion;
        // Spring tuning. omega scales with springStiffness; zeta locked at 0.7
        // — slightly under-damped so the return motion has a tiny life kick.
        // Stiffness slider acts as a frequency multiplier (the "feel" knob).
        const omega = 12.0 * Math.max(0.001, springStiffness); // rad/s
        const zeta = 0.7;
        const k = omega * omega;
        const c = 2 * zeta * omega;
        // Rotation spring — slightly stiffer so tilt resolves faster than
        // translation (looks crisper).
        const omegaR = 16.0 * Math.max(0.001, springStiffness);
        const kR = omegaR * omegaR;
        const cR = 2 * 0.8 * omegaR;
        // Displacement model. We DON'T add a raw acceleration to the linear
        // sim (a stiff spring instantly cancels a small force, so a literal
        // 1/r² acceleration produced ~0.07px of visible motion — invisible).
        // Instead we compute a TARGET OFFSET for the letter and drive the
        // spring toward it via k·(target − current), the same shape the tilt
        // and word-float terms already use. The Plummer-softened 1/(r²+ε²)
        // curve still shapes the magnitude, but it's normalized so the PEAK
        // (cursor sitting on the letter) reaches MAX_DISP px, and a letter
        // 60px out at radius 180 lands ~24px — matching the intended feel.
        const MAX_DISP = 60 * magneticStrength; // peak offset (px) at the cursor
        const radius = Math.max(10, magneticRadius);
        const radius2 = radius * radius;
        const sign = repel ? +1 : -1; // repel pushes letter AWAY from cursor
        const tiltAmount = Math.max(0, maxTilt);
        const floatStrength = Math.max(0, wordFloatStrength);
        // ── Determine hovered word (closest-letter with hysteresis) ────────
        // Build the candidate via "closest word centroid within an expanded
        // hover box." A letter-by-letter scan would be N*log(words); for our
        // sizes the words array is small (<= ~10), so a direct word-centroid
        // scan is cheaper and stable.
        let newHovered = -1;
        if (pointerActive && words.length > 0) {
            let bestD2 = Infinity;
            for (let wi = 0; wi < words.length; wi++) {
                const w = words[wi];
                const dx = px - w.cx;
                const dy = py - w.cy;
                // Use a slightly expanded box: anything inside the word's
                // bounding ellipse is a candidate. Pick the smallest squared
                // distance so we don't flicker between two adjacent words.
                const inside = (dx * dx) / (w.halfW * w.halfW) + (dy * dy) / (w.halfH * w.halfH) <= 1.0;
                if (inside) {
                    const d2 = dx * dx + dy * dy;
                    if (d2 < bestD2) {
                        bestD2 = d2;
                        newHovered = wi;
                    }
                }
            }
        }
        // Hysteresis: only swap hovered word once the cursor has clearly
        // committed to a new word (we already gated by `inside` above; here
        // we also keep the previous hover if we're still inside its box).
        const prevHovered = hoveredWordRef.current;
        if (prevHovered >= 0 && prevHovered < words.length) {
            const prev = words[prevHovered];
            const dxP = px - prev.cx;
            const dyP = py - prev.cy;
            const insidePrev = (dxP * dxP) / (prev.halfW * prev.halfW) + (dyP * dyP) / (prev.halfH * prev.halfH) <= 1.15;
            if (insidePrev && newHovered === -1) {
                // Still hovering the same word from a near-miss → keep it.
                newHovered = prevHovered;
            }
        }
        hoveredWordRef.current = newHovered;
        // Resolve the global word index of the hovered word (for color swap).
        const hoveredGlobalWordIdx = newHovered >= 0 && newHovered < words.length
            ? words[newHovered].wordIndex
            : -1;
        // ── Per-letter sim ─────────────────────────────────────────────────
        for (let i = 0; i < arr.length; i++) {
            const s = arr[i];
            const el = s.el;
            if (!el)
                continue;
            // Linear spring acceleration toward rest.
            let ax = -k * s.dx - c * s.vx;
            let ay = -k * s.dy - c * s.vy;
            let aRot = -kR * s.dRot - cR * s.vRot;
            if (pointerActive) {
                // Vector FROM cursor TO letter's REST position. We use the rest
                // point (not the displaced point) so the target is stable and
                // the letter doesn't chase its own moved position into a
                // runaway loop.
                const rx = s.restX - px;
                const ry = s.restY - py;
                const r2 = rx * rx + ry * ry;
                if (r2 < radius2) {
                    const r = Math.sqrt(r2);
                    // Radial falloff: 1 at the cursor, 0 at the rim. Squared
                    // for a soft shoulder near the rim and a punchy core. This
                    // is the PRIMARY magnitude shape (bounded, so no singular
                    // blowup); the invR guard below protects the direction
                    // divide right at r=0.
                    const falloff = 1.0 - r / radius;
                    const falloff2 = falloff * falloff;
                    const amp = MAX_DISP * falloff2; // target distance (px)
                    // Direction: sign·r̂ — REPEL pushes the letter outward
                    // (away from cursor); ATTRACT pulls it inward.
                    const invR = r > 0.0001 ? 1.0 / r : 0.0;
                    const tx = sign * amp * rx * invR; // target offset X
                    const ty = sign * amp * ry * invR; // target offset Y
                    // Drive the linear spring toward the target offset. With
                    // the neutral −k·dx term already in ax/ay, adding k·target
                    // yields k·(target − dx): a critically-tracked spring that
                    // actually reaches a visible steady-state displacement.
                    ax += k * tx;
                    ay += k * ty;
                    // Tilt: rotate toward (or away from) the cursor in
                    // proportion to the X offset of the cursor. Drive the
                    // rotation spring toward this target tilt.
                    const targetTilt = -sign * (rx / radius) * tiltAmount;
                    aRot += kR * targetTilt;
                }
            }
            // Word float: if this letter belongs to the hovered word, push
            // it upward (-Y) until it's lifted. The lift target is constant
            // per letter (we don't decay it while hovered); the spring
            // integration handles bringing it to rest at that lifted point.
            if (hoveredGlobalWordIdx >= 0 &&
                s.wordIndex === hoveredGlobalWordIdx &&
                !reducedMotion) {
                // Pin the float force as a target offset → apply via spring.
                // Pushing letters with a constant force gives a steady-state
                // y = -F/k offset, so we calibrate so 0.8 strength produces
                // roughly ~0.55em of lift (tuned by visual test). Slight
                // per-letter phase shift adds organic stagger.
                const lift = -32 * floatStrength;
                const phase = (i * 0.55) % 1.0;
                const targetY = lift + Math.sin(phase * Math.PI * 2) * 2 * floatStrength;
                ay += k * (targetY - s.dy) * 1.4; // 1.4x extra so the lift wins over neutral spring
            }
            // Semi-implicit Euler integration (stable for stiff springs).
            s.vx += ax * dt;
            s.vy += ay * dt;
            s.vRot += aRot * dt;
            s.dx += s.vx * dt;
            s.dy += s.vy * dt;
            s.dRot += s.vRot * dt;
            // Velocity / displacement caps. Letters drifting > 200px from rest
            // look broken; clamp gently so a pathological config (stiffness
            // 0.1 + strength 2.0 + tiny radius) can't make them fly off.
            if (s.dx > 200) {
                s.dx = 200;
                if (s.vx > 0)
                    s.vx = 0;
            }
            if (s.dx < -200) {
                s.dx = -200;
                if (s.vx < 0)
                    s.vx = 0;
            }
            if (s.dy > 200) {
                s.dy = 200;
                if (s.vy > 0)
                    s.vy = 0;
            }
            if (s.dy < -200) {
                s.dy = -200;
                if (s.vy < 0)
                    s.vy = 0;
            }
            if (s.dRot > 45) {
                s.dRot = 45;
                if (s.vRot > 0)
                    s.vRot = 0;
            }
            if (s.dRot < -45) {
                s.dRot = -45;
                if (s.vRot < 0)
                    s.vRot = 0;
            }
            // Write transform.
            const tx = s.dx;
            const ty = s.dy;
            const rot = s.dRot;
            // translate3d hints GPU compositing; CSS rotate after translate.
            el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) rotate(${rot.toFixed(2)}deg)`;
        }
    });
    // ── Word color swap (separate from rAF so React doesn't re-render every
    // frame; we use a CSS class toggle on the parent and an attribute lookup
    // by global word index). To avoid React state, we mutate inline color in
    // a tiny secondary rAF that runs at low frequency.
    const colorTimerRef = React.useRef(0);
    useHeroAnimationFrame(rootRef, ({ delta }) => {
        colorTimerRef.current += delta;
        if (colorTimerRef.current < 0.08)
            return; // ~12.5Hz
        colorTimerRef.current = 0;
        const hovered = hoveredWordRef.current;
        const words = wordsRef.current;
        if (!words.length)
            return;
        const accent = props.accentColor;
        for (let wi = 0; wi < words.length; wi++) {
            const w = words[wi];
            const isHover = wi === hovered && !reducedMotion;
            for (const idx of w.letterIndices) {
                const el = letterRefs.current[idx];
                if (el) {
                    el.style.color = isHover ? accent : '';
                }
            }
        }
    });
    const clickHandler = makeClickHandler(onCTAClick);
    // Render: per-line spans → per-word spans → per-letter spans.
    let flatLetterIndex = 0;
    return (_jsxs("div", { className: "mlf-content-root", style: rootCssVars, children: [_jsx("h1", { ref: headingRef, className: "mlf-heading", children: parsed.lines.map((line, li) => (_jsx("span", { className: "mlf-line", children: line.words.map((word, wi) => {
                        const wordChildren = [];
                        for (let ci = 0; ci < word.chars.length; ci++) {
                            const letterIdx = flatLetterIndex++;
                            const ch = word.chars[ci];
                            wordChildren.push(_jsx("span", { className: "mlf-letter", ref: (el) => {
                                    letterRefs.current[letterIdx] = el;
                                }, children: ch }, `l-${letterIdx}`));
                        }
                        const isLastWord = wi === line.words.length - 1;
                        return (_jsxs(React.Fragment, { children: [_jsx("span", { className: "mlf-word", children: wordChildren }), !isLastWord ? ' ' : null] }, `w-${li}-${wi}`));
                    }) }, `line-${li}`))) }), subheading ? _jsx("p", { className: "mlf-subheading", children: subheading }) : null, ctaLabel ? (_jsxs("button", { type: "button", className: "mlf-cta", onClick: clickHandler, children: [_jsx("span", { children: ctaLabel }), _jsx("span", { className: "mlf-cta-arrow", "aria-hidden": "true", children: "\u2192" })] })) : null] }));
}
export { metadata };
export default function MagneticLetterField(props) {
    return _jsx(CrazyGLWrapper, { hero: MagneticLetterFieldInner, metadata: metadata, ...props });
}
