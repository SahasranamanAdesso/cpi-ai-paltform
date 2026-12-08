const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const root = path.join(__dirname, "..");
const {
  parseImages,
  buildUserContent,
  MAX_IMAGE_BYTES
} = require(path.join(root, "srv", "image-validation.js"));

// Minimal files that carry each format's real leading bytes
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("pngbody")
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpegbody")]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"), Buffer.from([0x10, 0, 0, 0]), Buffer.from("WEBP"), Buffer.from("vp8 body")
]);

const b64 = (buf) => buf.toString("base64");
const entry = (mediaType, buf, name = "pic") => ({ name, mediaType, data: b64(buf) });
const asJson = (list) => JSON.stringify(list);

test("accepts PNG, JPEG and WEBP with matching bytes", () => {
  const result = parseImages(asJson([
    entry("image/png", PNG, "a.png"),
    entry("image/jpeg", JPEG, "b.jpg"),
    entry("image/webp", WEBP, "c.webp")
  ]));

  assert.deepEqual(result.map((i) => i.mediaType), ["image/png", "image/jpeg", "image/webp"]);
  assert.equal(result[0].data, b64(PNG));
});

test("maps image/jpg to image/jpeg", () => {
  const [image] = parseImages(asJson([entry("image/jpg", JPEG)]));
  assert.equal(image.mediaType, "image/jpeg");
});

test("empty or missing input means no images", () => {
  assert.deepEqual(parseImages(undefined), []);
  assert.deepEqual(parseImages(null), []);
  assert.deepEqual(parseImages(""), []);
  assert.deepEqual(parseImages("[]"), []);
});

test("rejects a type that is not PNG, JPEG or WEBP", () => {
  assert.throws(() => parseImages(asJson([entry("image/gif", PNG)])), /not supported/);
  assert.throws(() => parseImages(asJson([entry("image/svg+xml", PNG)])), /not supported/);
  assert.throws(() => parseImages(asJson([entry("application/pdf", PNG)])), /not supported/);
});

test("rejects a file whose bytes do not match the declared type", () => {
  // PNG bytes declared as JPEG
  assert.throws(() => parseImages(asJson([entry("image/jpeg", PNG)])), /not a real JPEG/);
  // Plain text declared as PNG
  assert.throws(
    () => parseImages(asJson([entry("image/png", Buffer.from("hello world"))])),
    /not a real PNG/
  );
});

test("rejects invalid base64", () => {
  const bad = [{ mediaType: "image/png", data: "not base64!!" }];
  assert.throws(() => parseImages(asJson(bad)), /not valid base64/);
  const oddLength = [{ mediaType: "image/png", data: "abc" }];
  assert.throws(() => parseImages(asJson(oddLength)), /not valid base64/);
});

test("rejects a single image over 3 MB", () => {
  const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
  assert.throws(() => parseImages(asJson([entry("image/png", big, "big.png")])), /larger than 3 MB/);
});

test("rejects a set of images over 8 MB in total", () => {
  const chunk = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024 - PNG.length)]);
  const list = [entry("image/png", chunk), entry("image/png", chunk), entry("image/png", chunk)];
  assert.throws(() => parseImages(asJson(list)), /8 MB in total/);
});

test("rejects more than 3 images", () => {
  const four = [1, 2, 3, 4].map(() => entry("image/png", PNG));
  assert.throws(() => parseImages(asJson(four)), /at most 3 images/);
});

test("rejects input that is not a JSON list", () => {
  assert.throws(() => parseImages("{not json"), /JSON list/);
  assert.throws(() => parseImages(asJson({ data: "x" })), /JSON list/);
  assert.throws(() => parseImages(asJson([null])), /no image data/);
});

test("buildUserContent returns the same plain string without images", () => {
  assert.equal(buildUserContent("Build a flow", []), "Build a flow");
  assert.equal(buildUserContent("Build a flow"), "Build a flow");
});

test("buildUserContent puts the text first, then one data URL per image in order", () => {
  const images = parseImages(asJson([entry("image/png", PNG), entry("image/webp", WEBP)]));
  const content = buildUserContent("Use the diagram", images);

  assert.deepEqual(content[0], { type: "text", text: "Use the diagram" });
  assert.deepEqual(content[1], {
    type: "image_url",
    image_url: { url: `data:image/png;base64,${b64(PNG)}` }
  });
  assert.deepEqual(content[2], {
    type: "image_url",
    image_url: { url: `data:image/webp;base64,${b64(WEBP)}` }
  });
  assert.equal(content.length, 3);
});
