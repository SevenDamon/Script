import { spawnSync } from "node:child_process";

const MAX_RGB_DISTANCE = Math.sqrt(3 * 255 * 255);

export function parseColor(value) {
  const normalized = String(value ?? "")
    .trim()
    .replace(/^0x/i, "")
    .replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(normalized)) {
    throw new Error("背景色必须是 auto 或六位十六进制颜色，例如 #1E4FD8。");
  }
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

export function colorToHex(color, prefix = "#") {
  const digits = [color.r, color.g, color.b]
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `${prefix}${digits}`;
}

export function colorDistance(left, right) {
  return Math.sqrt(
    (left.r - right.r) ** 2
      + (left.g - right.g) ** 2
      + (left.b - right.b) ** 2,
  ) / MAX_RGB_DISTANCE;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

export function estimateDominantBorderColor(rgb, width, height, options = {}) {
  if (!Buffer.isBuffer(rgb) || rgb.length !== width * height * 3) {
    throw new Error("RGB 帧数据长度与画面尺寸不一致。");
  }
  const bandRatio = options.bandRatio ?? 0.06;
  const stride = options.stride ?? 1;
  const band = Math.max(2, Math.round(Math.min(width, height) * bandRatio));
  const histogram = new Uint32Array(512);
  let sampled = 0;

  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      if (x >= band && x < width - band && y >= band && y < height - band) continue;
      const offset = (y * width + x) * 3;
      const bucket = ((rgb[offset] >> 5) << 6)
        | ((rgb[offset + 1] >> 5) << 3)
        | (rgb[offset + 2] >> 5);
      histogram[bucket] += 1;
      sampled += 1;
    }
  }

  let winningBucket = 0;
  for (let index = 1; index < histogram.length; index += 1) {
    if (histogram[index] > histogram[winningBucket]) winningBucket = index;
  }

  const red = [];
  const green = [];
  const blue = [];
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      if (x >= band && x < width - band && y >= band && y < height - band) continue;
      const offset = (y * width + x) * 3;
      const bucket = ((rgb[offset] >> 5) << 6)
        | ((rgb[offset + 1] >> 5) << 3)
        | (rgb[offset + 2] >> 5);
      if (bucket !== winningBucket) continue;
      red.push(rgb[offset]);
      green.push(rgb[offset + 1]);
      blue.push(rgb[offset + 2]);
    }
  }

  if (red.length === 0) throw new Error("无法从画面边缘识别背景色。");
  return {
    color: { r: median(red), g: median(green), b: median(blue) },
    dominance: red.length / sampled,
    band,
    samples: sampled,
  };
}

export function combineColorSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error("至少需要一个背景色样本。");
  }
  const color = {
    r: median(samples.map((sample) => sample.color.r)),
    g: median(samples.map((sample) => sample.color.g)),
    b: median(samples.map((sample) => sample.color.b)),
  };
  return {
    color,
    maxDistance: Math.max(...samples.map((sample) => colorDistance(sample.color, color))),
    minDominance: Math.min(...samples.map((sample) => sample.dominance)),
  };
}

export function inferDespill(color, requested = "auto") {
  const normalized = String(requested ?? "auto").toLowerCase();
  if (["none", "green", "blue"].includes(normalized)) return normalized;
  if (normalized !== "auto") {
    throw new Error("--despill 只能是 auto、none、green 或 blue。");
  }
  if (color.g >= color.r + 55 && color.g >= color.b + 55) return "green";
  if (color.b >= color.r + 55 && color.b >= color.g + 55) return "blue";
  return "none";
}

export function buildKeyFilter(options) {
  const color = colorToHex(options.color, "0x");
  const filters = [
    "format=rgba",
    `colorkey=${color}:${options.similarity}:${options.blend}`,
  ];
  if (options.despill === "green" || options.despill === "blue") {
    filters.push(`despill=type=${options.despill}:mix=${options.despillMix}:expand=0`);
  }
  filters.push("format=rgba");
  return filters.join(",");
}

export function parseRate(value) {
  const [numerator, denominator = "1"] = String(value || "0/1").split("/");
  const result = Number(numerator) / Number(denominator);
  return Number.isFinite(result) ? result : 0;
}

export function calculateSampleSize(width, height, maximum = 640) {
  const ratio = Math.min(1, maximum / Math.max(width, height));
  const even = (value) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(width * ratio), height: even(height * ratio) };
}

export function captureRgbFrame(ffmpeg, input, time, width, height) {
  const result = spawnSync(ffmpeg, [
    "-v", "error",
    "-ss", String(time),
    "-i", input,
    "-map", "0:v:0",
    "-frames:v", "1",
    "-vf", `scale=${width}:${height}:flags=area,format=rgb24`,
    "-f", "rawvideo",
    "pipe:1",
  ], { encoding: null, maxBuffer: Math.max(64 * 1024 * 1024, width * height * 4) });
  if (result.error || result.status !== 0) {
    const detail = result.stderr ? result.stderr.toString("utf8").trim() : "";
    throw new Error(`读取 ${time.toFixed(2)} 秒画面失败。${detail ? `\n${detail}` : ""}`);
  }
  if (result.stdout.length !== width * height * 3) {
    throw new Error(`读取 ${time.toFixed(2)} 秒画面时得到不完整的 RGB 数据。`);
  }
  return result.stdout;
}
