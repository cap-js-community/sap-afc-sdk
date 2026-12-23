"use strict";

const cds = require("@sap/cds");

process.env.SAP_AFC_SDK_PLUGIN_PACKAGE = ".";

module.exports = async (options) => {
  await require("../cds-plugin");
  return cds.server(enhanceOptions(options));
};

function enhanceOptions(options) {
  return hideServices(options);
}

function hideServices(options) {
  const serviceIds = new Set([
    "featureservice",
    "sapafcsdk_scheduling_processingservice",
    "sapafcsdk_scheduling_websocketservice",
    "afc",
  ]);

  if (options?.index === undefined && cds.env.server.index) {
    const index = require("@sap/cds/app/index");
    options = {
      ...options,
      index: (_req, res) => {
        res.send(
          index.html.replace(/\n[ \t]*<details id="([^"]+)"[^>]*>[\s\S]*?<\/details>/g, (block, id) =>
            serviceIds.has(id) ? "" : block,
          ),
        );
      },
    };
  }
  return options;
}
