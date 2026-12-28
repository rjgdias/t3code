import type { GraphView } from "@t3tools/client-runtime/second-brain-graph";

import type { NoteGraphContent } from "./NoteGraphScene";
import { NOTE_GROUP_STYLES, NOTE_SHAPE_CORNERS } from "./noteGraphPalette";

/** Red, green and blue from 0 to 1. */
export type Rgb = readonly [number, number, number];

const VIEW = `
uniform vec2 uSize;
uniform vec3 uView;
vec4 place(vec2 point) {
  vec2 at = (point * uView.z + uView.xy) / uSize;
  return vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}`;

const LINE_VERTEX = `#version 300 es
in vec2 aPoint;
in float aAlong;
out float vAlong;
${VIEW}
void main() {
  gl_Position = place(aPoint);
  vAlong = aAlong * uView.z;
}`;

const LINE_FRAGMENT = `#version 300 es
precision highp float;
in float vAlong;
uniform vec4 uColor;
out vec4 color;
void main() {
  if (mod(vAlong, 8.0) > 4.0) discard;
  color = vec4(uColor.rgb * uColor.a, uColor.a);
}`;

const POINT_VERTEX = `#version 300 es
in vec2 aPoint;
in float aRadius;
uniform float uRatio;
uniform float uGrowth;
out float vRadius;
${VIEW}
void main() {
  gl_Position = place(aPoint);
  vRadius = aRadius * uGrowth * uRatio;
  gl_PointSize = vRadius * 2.8 + 4.0;
}`;

// A shape is the inside of all its edges; a circle has none.
const POINT_FRAGMENT = `#version 300 es
precision highp float;
in float vRadius;
uniform vec3 uColor;
uniform vec3 uInside;
uniform float uBorder;
uniform vec3 uEdges[6];
uniform int uEdgeCount;
out vec4 color;
void main() {
  vec2 at = (gl_PointCoord - 0.5) * (vRadius * 2.8 + 4.0);
  float past = uEdgeCount == 0 ? length(at) - vRadius : -1e6;
  for (int edge = 0; edge < uEdgeCount; edge++) {
    past = max(past, dot(at, uEdges[edge].xy) - uEdges[edge].z * vRadius);
  }
  float border = uBorder / 2.0;
  float alpha = clamp(0.5 - past + border, 0.0, 1.0);
  float inside = uBorder == 0.0 ? 0.0 : clamp(0.5 - past - border, 0.0, 1.0);
  color = vec4(mix(uColor, uInside, inside) * alpha, alpha);
}`;

const edgesOf = (corners: ReadonlyArray<readonly [number, number]>) =>
  corners.flatMap(([x, y], index) => {
    const [nextX, nextY] = corners[(index + 1) % corners.length]!;
    const length = Math.hypot(nextX - x, nextY - y);
    const normal = [(nextY - y) / length, (x - nextX) / length] as const;
    return [...normal, normal[0] * x + normal[1] * y];
  });

const SHAPE_EDGES = NOTE_GROUP_STYLES.map(({ shape }) =>
  shape === "circle" ? [] : edgesOf(NOTE_SHAPE_CORNERS[shape]),
);

function makeProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) === true ? program : null;
}

/**
 * Draws every line and point. On a screen scaled to 150%, a 2D canvas took 250 ms a frame for 5,000
 * notes and could crash the page. Null where WebGL 2 is not available.
 */
export function makeNoteGraphWebGl(canvas: HTMLCanvasElement) {
  // The points smooth their own edges, and smoothing the lines made a frame up to four times as slow.
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
  if (gl === null || gl.isContextLost()) return null;
  const lineProgram = makeProgram(gl, LINE_VERTEX, LINE_FRAGMENT);
  const pointProgram = makeProgram(gl, POINT_VERTEX, POINT_FRAGMENT);
  if (lineProgram === null || pointProgram === null) return null;

  const buffers = Array.from({ length: 5 }, () => gl.createBuffer());
  const [placeBuffer, lineIndexes, dashes, radiusBuffer, pointIndexes] = buffers as [
    WebGLBuffer,
    WebGLBuffer,
    WebGLBuffer,
    WebGLBuffer,
    WebGLBuffer,
  ];
  const attribute = (
    program: WebGLProgram,
    name: string,
    from: WebGLBuffer,
    size: number,
    stride = 0,
    offset = 0,
  ) => {
    const at = gl.getAttribLocation(program, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, from);
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset);
    return at;
  };
  const layout = (set: () => void) => {
    const made = gl.createVertexArray();
    gl.bindVertexArray(made);
    set();
    gl.bindVertexArray(null);
    return made;
  };
  const foundLines = layout(() => {
    attribute(lineProgram, "aPoint", placeBuffer, 2);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineIndexes);
  });
  const missingLines = layout(() => {
    attribute(lineProgram, "aPoint", dashes, 2, 12);
    attribute(lineProgram, "aAlong", dashes, 1, 12, 8);
  });
  const points = layout(() => {
    attribute(pointProgram, "aPoint", placeBuffer, 2);
    attribute(pointProgram, "aRadius", radiusBuffer, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pointIndexes);
  });
  const uniform = (program: WebGLProgram, name: string) => gl.getUniformLocation(program, name);

  let foundCount = 0;
  let missing: ReadonlyArray<number> = [];
  /** How many points each group has, in the order of `pointIndexes`; the missing notes come last. */
  let groupCounts: ReadonlyArray<number> = [];

  return {
    setContent: ({ graph, shown, groupOf }: NoteGraphContent, radii: Float32Array) => {
      const found: number[] = [];
      const absent: number[] = [];
      for (let at = 0; at < graph.lines.length; at += 2) {
        const source = graph.lines[at]!;
        const target = graph.lines[at + 1]!;
        if (shown[source] !== 1 || shown[target] !== 1) continue;
        (target >= graph.noteCount ? absent : found).push(source, target);
      }
      foundCount = found.length;
      missing = absent;
      const groups: number[][] = Array.from({ length: NOTE_GROUP_STYLES.length + 2 }, () => []);
      for (let index = 0; index < graph.size; index += 1) {
        if (shown[index] !== 1) continue;
        const group =
          index >= graph.noteCount
            ? NOTE_GROUP_STYLES.length + 1
            : Math.min(groupOf[index]!, NOTE_GROUP_STYLES.length);
        groups[group]!.push(index);
      }
      groupCounts = groups.map((indexes) => indexes.length);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineIndexes);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(found), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pointIndexes);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(groups.flat()), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, radiusBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, radii, gl.STATIC_DRAW);
    },
    setPositions: (positions: Float32Array) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, placeBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
      const vertices = new Float32Array((missing.length / 2) * 6);
      for (let at = 0; at < missing.length; at += 2) {
        const x = positions[missing[at]! * 2]!;
        const y = positions[missing[at]! * 2 + 1]!;
        const toX = positions[missing[at + 1]! * 2]!;
        const toY = positions[missing[at + 1]! * 2 + 1]!;
        vertices.set([x, y, 0, toX, toY, Math.hypot(toX - x, toY - y)], at * 3);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, dashes);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
    },
    clear: ([red, green, blue]: Rgb) => {
      gl.clearColor(red, green, blue, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    paint: (
      { x, y, scale }: GraphView,
      size: { readonly width: number; readonly height: number; readonly ratio: number },
      growth: number,
      colors: {
        readonly background: Rgb;
        readonly muted: Rgb;
        readonly groups: ReadonlyArray<Rgb>;
      },
      lineOpacity: number,
    ) => {
      const place = (program: WebGLProgram) => {
        gl.useProgram(program);
        gl.uniform2f(uniform(program, "uSize"), size.width, size.height);
        gl.uniform3f(uniform(program, "uView"), x, y, scale);
      };
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      place(lineProgram);
      gl.uniform4f(uniform(lineProgram, "uColor"), ...colors.muted, lineOpacity);
      gl.bindVertexArray(foundLines);
      gl.drawElements(gl.LINES, foundCount, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(missingLines);
      gl.drawArrays(gl.LINES, 0, missing.length);

      place(pointProgram);
      gl.uniform1f(uniform(pointProgram, "uRatio"), size.ratio);
      gl.uniform1f(uniform(pointProgram, "uGrowth"), growth);
      gl.uniform3f(uniform(pointProgram, "uInside"), ...colors.background);
      gl.bindVertexArray(points);
      let offset = 0;
      for (const [group, count] of groupCounts.entries()) {
        if (count > 0) {
          const edges = SHAPE_EDGES[group] ?? [];
          const hollow = group === NOTE_GROUP_STYLES.length + 1;
          gl.uniform3f(uniform(pointProgram, "uColor"), ...(colors.groups[group] ?? colors.muted));
          gl.uniform1f(uniform(pointProgram, "uBorder"), hollow ? 1.5 * size.ratio : 0);
          gl.uniform1i(uniform(pointProgram, "uEdgeCount"), edges.length / 3);
          if (edges.length > 0) gl.uniform3fv(uniform(pointProgram, "uEdges"), edges);
          gl.drawElements(gl.POINTS, count, gl.UNSIGNED_INT, offset * 4);
        }
        offset += count;
      }
      gl.bindVertexArray(null);
    },
    dispose: () => {
      for (const buffer of buffers) gl.deleteBuffer(buffer);
      for (const made of [foundLines, missingLines, points]) gl.deleteVertexArray(made);
      gl.deleteProgram(lineProgram);
      gl.deleteProgram(pointProgram);
    },
  };
}
