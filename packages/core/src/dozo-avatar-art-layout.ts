/** Where each character's drawing is grouped and what each group scales around. */

import type { DozoCharacter, DozoShape } from "./dozo-avatar-art-drawings.js";
import { DOZO_AVATAR_ART } from "./dozo-avatar-art-drawings.js";

/** A group of shapes that move together, and the point it scales around, in the 64-unit canvas. */
export interface DozoAvatarGroup {
  part: DozoShape[0];
  shapes: readonly DozoShape[];
  originX: number;
  originY: number;
}

type Point = readonly [x: number, y: number];

/** The corners of a box. */
const corners = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** Points that bound a shape, before its own transform. */
function shapePoints(tag: DozoShape[1], attrs: DozoShape[3]): Point[] {
  const n = (name: string) => Number(attrs[name]);
  if (tag === "circle")
    return corners(n("cx") - n("r"), n("cy") - n("r"), n("cx") + n("r"), n("cy") + n("r"));
  if (tag === "ellipse") {
    return corners(n("cx") - n("rx"), n("cy") - n("ry"), n("cx") + n("rx"), n("cy") + n("ry"));
  }
  if (tag === "rect") return corners(n("x"), n("y"), n("x") + n("width"), n("y") + n("height"));
  // Absolute M, L, C, Q, A and Z only, which is all the art uses. An arc counts by its end point.
  const arity: Record<string, number> = { M: 2, L: 2, C: 6, Q: 4, A: 7 };
  const points: Point[] = [];
  for (const [, letter, args] of String(attrs.d).matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const size = arity[letter as string];
    if (!size) continue;
    const numbers = (args as string).match(/-?\d*\.?\d+/g)?.map(Number) ?? [];
    for (let at = 0; at + size <= numbers.length; at += size) {
      const chunk = numbers.slice(at, at + size);
      if (letter === "A") points.push([chunk[5] as number, chunk[6] as number]);
      else
        for (let i = 0; i < size; i += 2) points.push([chunk[i] as number, chunk[i + 1] as number]);
    }
  }
  return points;
}

/** Applies `translate(x y)` and `rotate(a [cx cy])`, the last one first, as SVG does. */
function transformed(points: Point[], transform: string | number | undefined): Point[] {
  const steps = [...String(transform ?? "").matchAll(/(translate|rotate)\(([^)]*)\)/g)].reverse();
  return steps.reduce((current, [, kind, list]) => {
    const [a = 0, b = 0, c = 0] = (list as string)
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    return current.map(([x, y]): Point => {
      if (kind === "translate") return [x + a, y + b];
      const radians = (a * Math.PI) / 180;
      const [dx, dy] = [x - b, y - c];
      return [
        b + dx * Math.cos(radians) - dy * Math.sin(radians),
        c + dx * Math.sin(radians) + dy * Math.cos(radians),
      ];
    });
  }, points);
}

/**
 * The box of a group's shapes. ponytail: a rotated circle or ellipse is bounded by its rotated
 * corners (a little roomy) rather than its exact curve; the origins are only a scaling pivot.
 */
function boundsOf(shapes: readonly DozoShape[]) {
  const points = shapes.flatMap(([, tag, , attrs]) =>
    transformed(shapePoints(tag, attrs), attrs.transform),
  );
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

const layouts = new Map<DozoCharacter, readonly DozoAvatarGroup[]>();

/**
 * The character's shapes grouped as the web drawing groups them: each head shape alone, each run
 * of accessory shapes and the run of eyes as one group, with the point a group scales around in the
 * 64-unit canvas. An accessory grows from the middle of its bottom edge, an eye from its middle.
 */
export function dozoAvatarLayout(character: DozoCharacter): readonly DozoAvatarGroup[] {
  const cached = layouts.get(character);
  if (cached) return cached;
  const runs: [part: DozoShape[0], shapes: DozoShape[]][] = [];
  for (const shape of DOZO_AVATAR_ART[character]) {
    const last = runs[runs.length - 1];
    if (last && last[0] === shape[0] && shape[0] !== "head") last[1].push(shape);
    else runs.push([shape[0], [shape]]);
  }
  const groups = runs.map(([part, shapes]): DozoAvatarGroup => {
    const { minX, maxX, minY, maxY } = boundsOf(shapes);
    return {
      part,
      shapes,
      originX: (minX + maxX) / 2,
      originY: part === "feature" ? maxY : (minY + maxY) / 2,
    };
  });
  layouts.set(character, groups);
  return groups;
}
