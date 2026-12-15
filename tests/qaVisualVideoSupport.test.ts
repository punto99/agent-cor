import test from "node:test";
import assert from "node:assert/strict";
import { imageMime } from "../convex/qaVisual/driveCsv.node";
import {
  formatTimestamp,
  isGifMime,
  isVideoFileName,
  isVideoMime,
  mediaKindOf,
} from "../convex/qaVisual/model/media";
import { nextAttempt } from "../convex/qaVisual/model/retryPolicy";

test("imageMime accepts PNG, JPEG, GIF, MP4, MOV and WebM and rejects unsupported files", () => {
  assert.equal(imageMime({ id: "1", name: "a.png", mimeType: "image/png" }), "image/png");
  assert.equal(imageMime({ id: "2", name: "a.jpg", mimeType: "image/jpeg" }), "image/jpeg");
  assert.equal(imageMime({ id: "3", name: "a.gif", mimeType: "image/gif" }), "image/gif");
  assert.equal(imageMime({ id: "4", name: "a.mp4", mimeType: "video/mp4" }), "video/mp4");
  assert.equal(imageMime({ id: "5", name: "a.mov", mimeType: "video/quicktime" }), "video/quicktime");
  assert.equal(imageMime({ id: "6", name: "a.webm", mimeType: "video/webm" }), "video/webm");
  assert.equal(imageMime({ id: "7", name: "a.pdf", mimeType: "application/pdf" }), null);
  assert.equal(imageMime({ id: "8", name: "a.psd", mimeType: "image/vnd.adobe.photoshop" }), null);
});

test("mediaKindOf and formatTimestamp classify and format video/gif/image cleanly", () => {
  assert.equal(mediaKindOf("spot.mp4", "video/mp4"), "video");
  assert.equal(mediaKindOf("reel.MOV"), "video");
  assert.equal(mediaKindOf("loop.webm"), "video");
  assert.equal(mediaKindOf("banner.gif", "image/gif"), "gif");
  assert.equal(mediaKindOf("post.png", "image/png"), "image");
  assert.equal(isVideoMime("video/mp4"), true);
  assert.equal(isGifMime("image/gif"), true);
  assert.equal(isVideoFileName("spot_15s.MP4"), true);
  assert.equal(formatTimestamp(0), "0:00");
  assert.equal(formatTimestamp(4.7), "0:04");
  assert.equal(formatTimestamp(65), "1:05");
});

test("retryPolicy never falls back to OpenAI when allowFallback is false (videos)", () => {
  const threeGeminiFailures = [
    { provider: "gemini" as const, code: "timeout" },
    { provider: "gemini" as const, code: "timeout" },
    { provider: "gemini" as const, code: "timeout" },
  ];
  assert.deepEqual(nextAttempt(threeGeminiFailures, undefined, true), {
    provider: "openai",
    delayMs: 0,
  });
  assert.equal(nextAttempt(threeGeminiFailures, undefined, false), null);
});
