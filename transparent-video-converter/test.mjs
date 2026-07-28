import assert from "node:assert/strict";
import {
  buildKeyFilter,
  calculateSampleSize,
  colorDistance,
  colorToHex,
  combineColorSamples,
  estimateDominantBorderColor,
  inferDespill,
  parseColor,
  parseRate,
} from "./lib.mjs";

function makeImage(width, height, background, subject) {
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = x >= 3 && x < width - 3 && y >= 3 && y < height - 3
        ? subject
        : background;
      const offset = (y * width + x) * 3;
      rgb[offset] = color.r;
      rgb[offset + 1] = color.g;
      rgb[offset + 2] = color.b;
    }
  }
  return rgb;
}

assert.deepEqual(parseColor("#1e4Fd8"), { r: 30, g: 79, b: 216 });
assert.equal(colorToHex({ r: 30, g: 79, b: 216 }), "#1E4FD8");
assert.throws(() => parseColor("blue"), /六位十六进制/);
assert.equal(parseRate("30000/1001").toFixed(3), "29.970");
assert.deepEqual(calculateSampleSize(1920, 1080), { width: 640, height: 360 });

const image = makeImage(
  40,
  30,
  { r: 31, g: 80, b: 215 },
  { r: 230, g: 180, b: 140 },
);
const estimate = estimateDominantBorderColor(image, 40, 30);
assert.ok(colorDistance(estimate.color, { r: 31, g: 80, b: 215 }) < 0.001);
assert.ok(estimate.dominance > 0.9);

const combined = combineColorSamples([
  { color: { r: 30, g: 78, b: 216 }, dominance: 0.9 },
  { color: { r: 32, g: 80, b: 214 }, dominance: 0.8 },
  { color: { r: 31, g: 79, b: 215 }, dominance: 0.7 },
]);
assert.deepEqual(combined.color, { r: 31, g: 79, b: 215 });
assert.equal(combined.minDominance, 0.7);
assert.equal(inferDespill({ r: 20, g: 220, b: 30 }), "green");
assert.equal(inferDespill({ r: 20, g: 40, b: 220 }), "blue");
assert.equal(inferDespill({ r: 220, g: 20, b: 30 }), "none");

const filter = buildKeyFilter({
  color: { r: 30, g: 79, b: 216 },
  similarity: 0.12,
  blend: 0.05,
  despill: "blue",
  despillMix: 0.1,
});
assert.match(filter, /colorkey=0X1E4FD8:0.12:0.05/i);
assert.match(filter, /despill=type=blue:mix=0.1/);

console.log("全部单元测试通过。");
