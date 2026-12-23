"use client";

import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

/** The elephants behind the lead one: each turned, smaller, and dimmer. */
const CHAIN = Array.from({ length: 5 }, (_, index) => ({
  angle: -(index * 30 - 20),
  brightness: 1 - index * 0.15,
  scale: 1 - index * 0.05,
}));

const TILT_DEGREES = 5;

/**
 * PGlite's elephant, followed by a chain of smaller ones in 3D. It tilts a
 * little toward the pointer, and stays still when motion is reduced.
 */
export const ElephantChain = ({ className }: { className?: string }) => {
  const scene = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = scene.current;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!element || reduceMotion.matches) {
      return;
    }
    let frame = 0;
    const onMove = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const tiltX = (event.clientY / window.innerHeight) * TILT_DEGREES - 10;
        const tiltY = (event.clientX / window.innerWidth) * TILT_DEGREES - 35;
        element.style.setProperty("--tilt-x", `${tiltX}deg`);
        element.style.setProperty("--tilt-y", `${tiltY}deg`);
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  return (
    <div aria-hidden="true" className={cn("perspective-[1000px]", className)}>
      <div className="elephant-scene relative" ref={scene}>
        {/* oxlint-disable-next-line next/no-img-element -- a static SVG, drawn in 3D */}
        <img
          alt=""
          className="w-full translate-z-[-50px] scale-110"
          height={305}
          src="/brand/icon-light.svg"
          width={368}
        />
        <div className="absolute inset-0 transform-3d">
          {CHAIN.map((elephant) => (
            <div
              className="elephant-follower"
              key={elephant.angle}
              style={
                {
                  "--angle": `${elephant.angle}deg`,
                  "--brightness": elephant.brightness,
                  "--scale": elephant.scale,
                } as CSSProperties
              }
            >
              {/* oxlint-disable-next-line next/no-img-element -- a static SVG, drawn in 3D */}
              <img
                alt=""
                className="-translate-x-1/2"
                height={305}
                src="/brand/icon-light.svg"
                width={368}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
