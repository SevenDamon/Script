#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  buildKeyFilter,
  calculateSampleSize,
  captureRgbFrame,
  colorToHex,
  combineColorSamples,
  estimateDominantBorderColor,
  inferDespill,
  parseColor,
  parseRate,
} from "./lib.mjs";

const DEFAULTS = {
  color: "auto",
  similarity: 0.12,
  blend: 0.05,
  despill: "auto",
  despillMix: 0.10,
  formats: "mov,gif",
  gifFps: 15,
  gifWidth: 960,
  gifAlphaThreshold: 96,
  webmCrf: 24,
};

function usage() {
  return `
纯色背景视频 -> 透明素材

用法：
  node convert.mjs "数字人.mp4"
  node convert.mjs --input "数字人.mp4" --color auto --formats mov,gif,webm

常用参数：
  --input <文件>               输入视频，也可作为第一个位置参数
  --out-dir <目录>             默认：输入文件旁的“文件名-transparent”目录
  --color auto|#RRGGBB         自动识别或手动指定背景色
  --similarity 0.12            抠色范围，过大可能抠穿主体
  --blend 0.05                 半透明软边范围
  --despill auto|none|green|blue
  --despill-mix 0.10           绿/蓝边去色强度
  --formats mov,gif,webm       mov=ProRes 4444；gif=PPT 备用；webm=网页备用
  --gif-fps 15
  --gif-width 960
  --help

注意：Windows PowerPoint 通常不能可靠播放带 Alpha 的 MOV；GIF 无音频且只有二值透明。
`;
}

function parseArgs(argv) {
  const args = { positional: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      args.positional.push(token);
      continue;
    }
    const name = token.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) args[name] = true;
    else {
      args[name] = next;
      index += 1;
    }
  }
  return args;
}

function numberOption(args, name, fallback, minimum, maximum) {
  const value = args[name] === undefined ? fallback : Number(args[name]);
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`--${name} 必须在 ${minimum} 到 ${maximum} 之间。`);
  }
  return value;
}

function ensureCommand(command) {
  const result = spawnSync(command, ["-version"], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    throw new Error(`找不到 ${command}。请先安装 FFmpeg，并确保它在 PATH 中。`);
  }
}

function probeMedia(ffprobe, input) {
  const result = spawnSync(ffprobe, [
    "-v", "error",
    "-show_streams",
    "-show_format",
    "-of", "json",
    input,
  ], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error("ffprobe 无法读取输入视频。");
  const payload = JSON.parse(result.stdout);
  const video = payload.streams?.find((stream) => stream.codec_type === "video");
  if (!video) throw new Error("输入文件中没有视频轨道。");
  const duration = Number(video.duration ?? payload.format?.duration ?? 0);
  return {
    width: Number(video.width),
    height: Number(video.height),
    duration: Number.isFinite(duration) ? duration : 0,
    avgFrameRate: video.avg_frame_rate,
    nominalFrameRate: video.r_frame_rate,
    fps: parseRate(video.avg_frame_rate),
    codec: video.codec_name,
    pixelFormat: video.pix_fmt,
    hasAudio: payload.streams.some((stream) => stream.codec_type === "audio"),
  };
}

function probeOutput(ffprobe, input) {
  const result = spawnSync(ffprobe, [
    "-v", "error",
    "-show_streams",
    "-of", "json",
    input,
  ], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`无法验证输出：${input}`);
  const streams = JSON.parse(result.stdout).streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  return {
    video,
    hasAudio: streams.some((stream) => stream.codec_type === "audio"),
  };
}

function analyzeDecodedAlpha(ffmpeg, input, width, height) {
  const sampleSize = calculateSampleSize(width, height);
  const result = spawnSync(ffmpeg, [
    "-v", "error",
    "-i", input,
    "-map", "0:v:0",
    "-frames:v", "1",
    "-vf", `scale=${sampleSize.width}:${sampleSize.height}:flags=area,format=rgba`,
    "-f", "rawvideo",
    "pipe:1",
  ], {
    encoding: null,
    maxBuffer: Math.max(64 * 1024 * 1024, sampleSize.width * sampleSize.height * 5),
  });
  if (result.error || result.status !== 0 || result.stdout.length === 0) {
    throw new Error(`无法解码输出 Alpha：${input}`);
  }
  let minimum = 255;
  let maximum = 0;
  for (let offset = 3; offset < result.stdout.length; offset += 4) {
    const alpha = result.stdout[offset];
    if (alpha < minimum) minimum = alpha;
    if (alpha > maximum) maximum = alpha;
  }
  return { minimum, maximum, sampleSize };
}

function verifyOutput(ffmpeg, ffprobe, output, kind, sourceHasAudio) {
  const probe = probeOutput(ffprobe, output);
  if (!probe.video) throw new Error(`${kind} 输出没有视频轨道。`);
  if (sourceHasAudio && kind !== "gif" && !probe.hasAudio) {
    throw new Error(`${kind} 输出意外丢失音频轨道。`);
  }

  if (kind === "mov") {
    if (probe.video.codec_name !== "prores" || !String(probe.video.pix_fmt).includes("a")) {
      throw new Error(`MOV 输出没有可识别的 ProRes Alpha：${probe.video.codec_name}/${probe.video.pix_fmt}`);
    }
  }
  if (kind === "webm" && String(probe.video.tags?.alpha_mode) !== "1") {
    throw new Error("WebM 输出缺少 alpha_mode=1 标记。");
  }

  let alpha = null;
  if (kind === "mov" || kind === "gif") {
    alpha = analyzeDecodedAlpha(
      ffmpeg,
      output,
      Number(probe.video.width),
      Number(probe.video.height),
    );
    if (alpha.minimum > 5 || alpha.maximum < 250) {
      throw new Error(
        `${kind} Alpha 验证失败（最小 ${alpha.minimum}，最大 ${alpha.maximum}）；请检查背景色和阈值。`,
      );
    }
  }
  return {
    codec: probe.video.codec_name,
    pixelFormat: probe.video.pix_fmt,
    alphaMode: probe.video.tags?.alpha_mode ?? null,
    hasAudio: probe.hasAudio,
    alpha,
  };
}

function sampleTimes(duration) {
  if (!(duration > 0.2)) return [0];
  const lastSafe = Math.max(0, duration - 0.12);
  return [...new Set([
    Math.min(0.05, lastSafe),
    Math.min(duration * 0.2, lastSafe),
    Math.min(duration * 0.5, lastSafe),
    Math.min(duration * 0.8, lastSafe),
  ].map((value) => Number(value.toFixed(3))))];
}

function detectColor(ffmpeg, input, media) {
  const sampleSize = calculateSampleSize(media.width, media.height);
  const samples = sampleTimes(media.duration).map((time) => {
    const rgb = captureRgbFrame(ffmpeg, input, time, sampleSize.width, sampleSize.height);
    const estimate = estimateDominantBorderColor(rgb, sampleSize.width, sampleSize.height);
    return { time, ...estimate };
  });
  return { sampleSize, samples, ...combineColorSamples(samples) };
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", windowsHide: true });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} 退出，错误码 ${code}。`));
    });
  });
}

async function writeAtomically(output, render) {
  const extension = path.extname(output);
  const temporary = path.join(
    path.dirname(output),
    `${path.basename(output, extension)}.partial${extension}`,
  );
  fs.rmSync(temporary, { force: true });
  try {
    await render(temporary);
    fs.rmSync(output, { force: true });
    fs.renameSync(temporary, output);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

async function makeMov(ffmpeg, input, output, filter) {
  await writeAtomically(output, (temporary) => run(ffmpeg, [
    "-hide_banner", "-y",
    "-i", input,
    "-map", "0:v:0",
    "-map", "0:a?",
    "-vf", filter,
    "-c:v", "prores_ks",
    "-profile:v", "4",
    "-pix_fmt", "yuva444p10le",
    "-alpha_bits", "16",
    "-vendor", "apl0",
    "-c:a", "pcm_s16le",
    temporary,
  ]));
}

async function makeWebm(ffmpeg, input, output, filter, crf) {
  await writeAtomically(output, (temporary) => run(ffmpeg, [
    "-hide_banner", "-y",
    "-i", input,
    "-map", "0:v:0",
    "-map", "0:a?",
    "-vf", filter,
    "-c:v", "libvpx-vp9",
    "-pix_fmt", "yuva420p",
    "-auto-alt-ref", "0",
    "-row-mt", "1",
    "-b:v", "0",
    "-crf", String(crf),
    "-c:a", "libopus",
    temporary,
  ]));
}

async function makeGif(ffmpeg, input, output, filter, options) {
  const graph = [
    `[0:v]${filter},fps=${options.gifFps},`,
    `scale=w='min(${options.gifWidth},iw)':h=-2:flags=lanczos,split[s0][s1];`,
    "[s0]palettegen=reserve_transparent=1:transparency_color=0x000000[p];",
    `[s1][p]paletteuse=dither=sierra2_4a:alpha_threshold=${options.gifAlphaThreshold}[gif]`,
  ].join("");
  await writeAtomically(output, (temporary) => run(ffmpeg, [
    "-hide_banner", "-y",
    "-i", input,
    "-filter_complex", graph,
    "-map", "[gif]",
    "-an",
    "-loop", "0",
    temporary,
  ]));
}

async function makeMattePreview(ffmpeg, input, output, filter, time) {
  await writeAtomically(output, (temporary) => run(ffmpeg, [
    "-hide_banner", "-loglevel", "warning", "-y",
    "-ss", String(time),
    "-i", input,
    "-map", "0:v:0",
    "-frames:v", "1",
    "-update", "1",
    "-vf", `${filter},alphaextract,scale=w='min(960,iw)':h=-2:flags=lanczos`,
    temporary,
  ]));
}

async function makeEdgePreview(ffmpeg, input, output, filter, time, width, height) {
  const graph = [
    `color=c=white:s=${width}x${height},format=rgba[light];`,
    `color=c=0x303030:s=${width}x${height},format=rgba[dark];`,
    `[0:v]${filter},scale=${width}:${height}:flags=lanczos[keyed];`,
    "[keyed]split=2[k1][k2];",
    "[light][k1]overlay=shortest=1[onlight];",
    "[dark][k2]overlay=shortest=1[ondark];",
    "[onlight][ondark]hstack=inputs=2[preview]",
  ].join("");
  await writeAtomically(output, (temporary) => run(ffmpeg, [
    "-hide_banner", "-loglevel", "warning", "-y",
    "-ss", String(time),
    "-i", input,
    "-filter_complex", graph,
    "-map", "[preview]",
    "-frames:v", "1",
    "-update", "1",
    temporary,
  ]));
}

function warnAboutDetection(detection) {
  if (!detection) return;
  if (detection.maxDistance > 0.08) {
    console.warn("警告：不同时刻识别到的边缘背景色差异较大，背景可能并非稳定纯色。");
  }
  if (detection.minDominance < 0.35) {
    console.warn("警告：背景色在画面边缘的占比偏低，人物可能贴边；请重点检查 Alpha 预览。");
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  const inputValue = args.input || args.positional[0];
  if (!inputValue) throw new Error(`${usage()}\n没有指定输入视频。`);

  const input = path.resolve(inputValue);
  if (!fs.existsSync(input) || !fs.statSync(input).isFile()) {
    throw new Error(`输入文件不存在：${input}`);
  }
  const ffmpeg = String(args.ffmpeg || "ffmpeg");
  const ffprobe = String(args.ffprobe || "ffprobe");
  ensureCommand(ffmpeg);
  ensureCommand(ffprobe);

  const similarity = numberOption(args, "similarity", DEFAULTS.similarity, 0.00001, 1);
  const blend = numberOption(args, "blend", DEFAULTS.blend, 0, 1);
  const despillMix = numberOption(args, "despill-mix", DEFAULTS.despillMix, 0, 1);
  const gifFps = numberOption(args, "gif-fps", DEFAULTS.gifFps, 1, 60);
  const gifWidth = Math.round(numberOption(args, "gif-width", DEFAULTS.gifWidth, 64, 3840));
  const gifAlphaThreshold = Math.round(numberOption(
    args,
    "gif-alpha-threshold",
    DEFAULTS.gifAlphaThreshold,
    0,
    255,
  ));
  const webmCrf = numberOption(args, "webm-crf", DEFAULTS.webmCrf, 0, 63);
  const formats = String(args.formats || DEFAULTS.formats)
    .split(",")
    .map((format) => format.trim().toLowerCase())
    .filter(Boolean);
  const unsupported = formats.filter((format) => !["mov", "gif", "webm"].includes(format));
  if (unsupported.length) throw new Error(`不支持的格式：${unsupported.join(", ")}`);

  const media = probeMedia(ffprobe, input);
  console.log(`输入：${input}`);
  console.log(`画面：${media.width}x${media.height}，${media.fps.toFixed(3)} fps，${media.duration.toFixed(2)} 秒`);

  let detection = null;
  let color;
  const requestedColor = String(args.color || DEFAULTS.color);
  if (requestedColor.toLowerCase() === "auto") {
    console.log("正在从多个时间点的画面边缘识别背景色……");
    detection = detectColor(ffmpeg, input, media);
    color = detection.color;
    console.log(`自动识别背景色：${colorToHex(color)}`);
    warnAboutDetection(detection);
  } else {
    color = parseColor(requestedColor);
    console.log(`使用手动背景色：${colorToHex(color)}`);
  }

  const despill = inferDespill(color, args.despill || DEFAULTS.despill);
  const filter = buildKeyFilter({ color, similarity, blend, despill, despillMix });
  const stem = path.basename(input, path.extname(input));
  const outDir = path.resolve(args["out-dir"] || path.join(path.dirname(input), `${stem}-transparent`));
  fs.mkdirSync(outDir, { recursive: true });
  const outputs = {};
  const verification = {};

  const previewTime = media.duration > 0 ? Math.min(media.duration / 2, media.duration - 0.05) : 0;
  outputs.preview = path.join(outDir, `${stem}_edge-preview-white-dark.png`);
  outputs.matte = path.join(outDir, `${stem}_matte-preview.png`);
  console.log("正在生成透明预览和 Alpha 蒙版……");
  const previewSize = calculateSampleSize(media.width, media.height, 480);
  await makeEdgePreview(
    ffmpeg,
    input,
    outputs.preview,
    filter,
    Math.max(0, previewTime),
    previewSize.width,
    previewSize.height,
  );
  await makeMattePreview(ffmpeg, input, outputs.matte, filter, Math.max(0, previewTime));

  if (formats.includes("mov")) {
    outputs.mov = path.join(outDir, `${stem}_alpha-prores4444.mov`);
    console.log("正在生成 ProRes 4444 Alpha MOV（文件会比较大）……");
    await makeMov(ffmpeg, input, outputs.mov, filter);
    verification.mov = verifyOutput(ffmpeg, ffprobe, outputs.mov, "mov", media.hasAudio);
  }
  if (formats.includes("gif")) {
    outputs.gif = path.join(outDir, `${stem}_ppt-transparent.gif`);
    console.log("正在生成 PowerPoint 备用透明 GIF（无音频）……");
    await makeGif(ffmpeg, input, outputs.gif, filter, { gifFps, gifWidth, gifAlphaThreshold });
    verification.gif = verifyOutput(ffmpeg, ffprobe, outputs.gif, "gif", media.hasAudio);
  }
  if (formats.includes("webm")) {
    outputs.webm = path.join(outDir, `${stem}_alpha-vp9.webm`);
    console.log("正在生成 VP9 Alpha WebM……");
    await makeWebm(ffmpeg, input, outputs.webm, filter, webmCrf);
    verification.webm = verifyOutput(ffmpeg, ffprobe, outputs.webm, "webm", media.hasAudio);
  }

  const report = {
    createdAt: new Date().toISOString(),
    input,
    media,
    key: {
      requestedColor,
      selectedColor: colorToHex(color),
      similarity,
      blend,
      despill,
      despillMix,
      autoDetection: detection ? {
        sampleSize: detection.sampleSize,
        maxDistance: detection.maxDistance,
        minDominance: detection.minDominance,
        samples: detection.samples.map((sample) => ({
          time: sample.time,
          color: colorToHex(sample.color),
          dominance: sample.dominance,
        })),
      } : null,
    },
    outputs,
    verification,
    compatibility: {
      mov: "ProRes 4444 含 Alpha 和音频；Windows PowerPoint 不保证按透明视频播放。",
      gif: "Windows PowerPoint 透明动画备用；无音频、256 色、二值透明。",
      webm: "适合支持 VP9 Alpha 的网页/应用；PowerPoint 不保证支持。",
      hevcAlpha: "本工具不会把普通 HEVC 冒充 HEVC Alpha；Windows FFmpeg 通常无法编码 Apple HEVC with Alpha。",
    },
  };
  outputs.report = path.join(outDir, `${stem}_conversion-report.json`);
  fs.writeFileSync(outputs.report, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log("\n转换完成：");
  for (const [kind, output] of Object.entries(outputs)) console.log(`  ${kind}: ${output}`);
  console.log("\n先打开 white-dark 边缘预览和 matte 蒙版检查抠像，再把成品放进 PPT。");
  if (formats.includes("gif") && media.hasAudio) {
    console.warn("重要：GIF 不含声音。若在 Windows PPT 使用 GIF，音频需要单独插入并设置为同时自动播放。");
  }
}

main().catch((error) => {
  console.error(`\n失败：${error.message}`);
  process.exitCode = 1;
});
