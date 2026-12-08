const { inspectZip } = require("./lib/iflow-viewer");

/*
 * @cpi-ai/compiler rearranges every ZIP at build time, so the platform does
 * not touch the layout: the ZIP is passed through byte-for-byte.
 *
 * This only reads the ZIP to build the diagram preview for the UI.
 * A preview failure never fails the request; it is returned as a warning.
 *
 * Returns { zipBuffer, preview, previewSvg, warnings }.
 * preview = { name, svg, snapshot, xml } is only built with includeSvg.
 */
function readGeneratedZip(zipBuffer, fileName, { includeSvg = false } = {}) {

  if (!includeSvg) {
    return { zipBuffer, preview: null, previewSvg: null, warnings: [] };
  }

  try {

    const view = inspectZip(zipBuffer, { fileName, includeSvg: true });
    const primary = view.iflows[0];

    const preview = primary
      ? {
          name: primary.name,
          svg: primary.svg,
          snapshot: primary.snapshot,
          xml: primary.xml
        }
      : null;

    return {
      zipBuffer,
      preview,
      previewSvg: preview ? preview.svg : null,
      warnings: []
    };

  } catch (error) {

    console.warn("Diagram preview skipped:", error.message);

    return {
      zipBuffer,
      preview: null,
      previewSvg: null,
      warnings: [`The diagram preview could not be shown: ${error.message}`]
    };
  }
}

module.exports = {
  readGeneratedZip
};
