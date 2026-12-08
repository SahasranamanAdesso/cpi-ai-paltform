/**
 * Images the user attaches to the scenario prompt.
 *
 * The browser sends them as a JSON array string on draftFlow:
 *   [{ "name": "diagram.png", "mediaType": "image/png", "data": "<base64>" }]
 *
 * This module is the authoritative check. The browser checks the same
 * rules first for quick feedback, but it cannot be trusted: the declared
 * media type is verified against the file's own leading bytes.
 *
 * buildUserContent() turns the text and the images into the OpenAI-style
 * content parts the AI Hub accepts for chat/completions. Without images
 * it returns the plain prompt string, so text-only requests are unchanged.
 */

const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp"];

// Leading bytes every file of the type starts with
const SIGNATURES = {
  "image/png": (b) => b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  "image/jpeg": (b) => b.length >= 3 &&
    b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) => b.length >= 12 &&
    b.toString("ascii", 0, 4) === "RIFF" &&
    b.toString("ascii", 8, 12) === "WEBP"
};

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function normalizeMediaType(value) {
  const type = String(value || "").trim().toLowerCase();
  return type === "image/jpg" ? "image/jpeg" : type;
}

function describe(image, index) {
  return image.name ? `"${String(image.name).slice(0, 100)}"` : `image ${index + 1}`;
}

// Returns the validated images as [{ name, mediaType, data }] (data = base64).
// An empty or missing value means "no images".
function parseImages(raw) {

  if (raw === undefined || raw === null || raw === "") {
    return [];
  }

  let list = raw;

  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      throw new Error("Images must be sent as a JSON list.");
    }
  }

  if (!Array.isArray(list)) {
    throw new Error("Images must be sent as a JSON list.");
  }

  if (list.length > MAX_IMAGES) {
    throw new Error(`You can attach at most ${MAX_IMAGES} images.`);
  }

  let total = 0;

  return list.map((image, index) => {

    const label = describe(image || {}, index);

    if (!image || typeof image !== "object" || typeof image.data !== "string") {
      throw new Error(`${label} has no image data.`);
    }

    const mediaType = normalizeMediaType(image.mediaType);

    if (!ALLOWED_TYPES.includes(mediaType)) {
      throw new Error(`${label} is not supported. Use PNG, JPG, JPEG or WEBP.`);
    }

    const data = image.data.trim();

    if (!data.length || data.length % 4 !== 0 || !BASE64_PATTERN.test(data)) {
      throw new Error(`${label} is not valid base64 image data.`);
    }

    const bytes = Buffer.from(data, "base64");

    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new Error(`${label} is larger than 3 MB.`);
    }

    total += bytes.length;

    if (total > MAX_TOTAL_BYTES) {
      throw new Error("The attached images are larger than 8 MB in total.");
    }

    if (!SIGNATURES[mediaType](bytes)) {
      throw new Error(`${label} is not a real ${mediaType.replace("image/", "").toUpperCase()} file.`);
    }

    return {
      name: image.name ? String(image.name).slice(0, 100) : null,
      mediaType,
      data
    };
  });
}

// Plain string when there are no images (identical request to before),
// otherwise the text part followed by one image_url part per image.
function buildUserContent(text, images = []) {

  if (!images || images.length === 0) {
    return text;
  }

  return [
    { type: "text", text },
    ...images.map((image) => ({
      type: "image_url",
      image_url: { url: `data:${image.mediaType};base64,${image.data}` }
    }))
  ];
}

module.exports = {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_TOTAL_BYTES,
  ALLOWED_TYPES,
  parseImages,
  buildUserContent
};
