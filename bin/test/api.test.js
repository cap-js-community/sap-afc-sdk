"use strict";

const fs = require("fs");
const path = require("path");
const shelljs = require("shelljs");
const commander = require("commander");
const { execFileSync } = require("child_process");
const { Module, createRequire } = require("module");
const api = require("../commands/api");

describe("API service broker", () => {
  let exec;
  let log;
  let brokerExists;
  let brokerName;
  let options;

  beforeEach(() => {
    brokerExists = true;
    brokerName = "example-broker";
    options = { server: "https://example.com", password: "secret" };
    log = vi.spyOn(console, "log").mockImplementation(() => {});

    const applicationPath = path.join(process.cwd(), "srv/src/main/resources/application.yaml");
    const existsSync = fs.existsSync;
    vi.spyOn(fs, "existsSync").mockImplementation((file) => {
      if (file === applicationPath) {
        return true;
      }
      if ([path.join(process.cwd(), "srv/broker.json"), path.join(process.cwd(), "mta.yaml")].includes(file)) {
        return false;
      }
      return existsSync(file);
    });
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((file, ...args) => {
      if (file === applicationPath) {
        return "sap-afc-sdk:\n  broker:\n    name: example\n";
      }
      return readFileSync(file, ...args);
    });

    exec = vi.spyOn(shelljs, "exec").mockImplementation((command) => {
      let stdout = "";
      const serviceInstanceName = `example${options.label ? `-${options.label}` : ""}-api`;
      if (command === "cf target") {
        stdout = "Logged in";
      } else if (command === "cf service-brokers") {
        stdout = brokerExists ? `${brokerName} https://example.com/broker` : "";
      } else if (/^cf (create|update)-service-broker /.test(command)) {
        brokerExists = true;
      } else if (command === "cf services") {
        stdout = `${serviceInstanceName} example standard ${brokerName}`;
      } else if (command === `cf service-keys ${serviceInstanceName}`) {
        stdout = `${serviceInstanceName}-key`;
      } else if (command === `cf service-key ${serviceInstanceName} ${serviceInstanceName}-key`) {
        stdout = JSON.stringify(
          { url: "https://auth.example.com", clientid: "client", clientsecret: "secret" },
          null,
          2,
        );
      } else {
        throw new Error(`Unexpected CF command: ${command}`);
      }
      return { code: 0, stdout, stderr: "" };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["--update", "--user"],
    ["-R", "-U"],
  ])("registers %s and %s with the default username", (updateOption, userOption) => {
    const command = api.register(new commander.Command());
    command.parse(["key", updateOption], { from: "user" });
    expect(command.opts()).toMatchObject({ update: true, user: "broker-user" });
    command.parse(["key", userOption, "custom-user"], { from: "user" });
    expect(command.opts().user).toBe("custom-user");
  });

  it.each([
    ["API", "KEY", "--update", "--user", "Custom-User", "-p", "Mixed-Case Password"],
    ["API", "KEY", "-R", "-U", "Custom-User", "-p", "Mixed-Case Password"],
    ["API", "-R", "-U", "Custom-User", "-p", "Mixed-Case Password", "key"],
    ["API", "-U", "Custom-User", "-R", "-p", "Mixed-Case Password", "key"],
  ])("preserves the case of broker credentials and flags passed through the CLI: %j", (...args) => {
    const output = execFileSync(
      process.execPath,
      [
        "-e",
        `
          const api = require(${JSON.stringify(require.resolve("../commands/api"))});
          api.handle = async function () { process.stdout.write(JSON.stringify(this.opts())); };
          process.argv = ["node", "afc", ...${JSON.stringify(args)}];
          require(${JSON.stringify(require.resolve("../afc"))});
        `,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(output)).toMatchObject({ update: true, user: "Custom-User", password: "Mixed-Case Password" });
    expect(JSON.parse(output)).not.toHaveProperty("reset");
    expect(JSON.parse(output)).not.toHaveProperty("url");
  });

  it.each([undefined, "custom-user"])("creates a broker using username %s", async (user) => {
    brokerExists = false;
    options.user = user;
    expect(await api.process("key", options)).toBe(true);
    expect(exec).toHaveBeenCalledWith(
      `cf create-service-broker example-broker '${user ?? "broker-user"}' 'secret' 'https://example.com/broker' --space-scoped`,
      { silent: true },
    );
  });

  it.each([undefined, "custom-user"])("updates an existing broker using username %s", async (user) => {
    options.update = true;
    options.user = user;
    expect(await api.process("key", options)).toBe(true);
    expect(exec).toHaveBeenCalledWith(
      `cf update-service-broker example-broker '${user ?? "broker-user"}' 'secret' 'https://example.com/broker'`,
      { silent: true },
    );
    expect(exec).toHaveBeenCalledWith("cf service-key example-api example-api-key", { silent: true });
  });

  it("keeps an existing broker when no update is requested", async () => {
    expect(await api.process("key", options)).toBe(true);
    expect(exec.mock.calls.map(([command]) => command).filter((command) => /-service-broker /.test(command))).toEqual(
      [],
    );
  });

  it("creates a missing broker when update is requested", async () => {
    brokerExists = false;
    options.update = true;
    expect(await api.process("key", options)).toBe(true);
    expect(exec).toHaveBeenCalledWith(
      "cf create-service-broker example-broker 'broker-user' 'secret' 'https://example.com/broker' --space-scoped",
      { silent: true },
    );
  });

  it("uses the broker label and honors the supplied server URL in CF projects", async () => {
    brokerName = "example-test-broker";
    options = { ...options, update: true, label: "test", server: "new.example.com" };
    const mtaPath = path.join(process.cwd(), "mta.yaml");
    const existsSync = fs.existsSync.getMockImplementation();
    fs.existsSync.mockImplementation((file) => file === mtaPath || existsSync(file));
    const readFileSync = fs.readFileSync.getMockImplementation();
    fs.readFileSync.mockImplementation((file, ...args) =>
      file === mtaPath
        ? "modules:\n  - name: example-srv\n    type: nodejs\n    path: gen/srv\n"
        : readFileSync(file, ...args),
    );
    expect(await api.process("key", options)).toBe(true);
    expect(exec).toHaveBeenCalledWith(
      "cf update-service-broker example-test-broker 'broker-user' 'secret' 'https://new.example.com/broker'",
      { silent: true },
    );
  });

  it("quotes apostrophes and shell metacharacters in broker credentials", async () => {
    options = { ...options, update: true, user: "broker's user", password: "it's $ecret; `value`" };
    expect(await api.process("key", options)).toBe(true);
    expect(exec).toHaveBeenCalledWith(
      "cf update-service-broker example-broker 'broker'\\''s user' 'it'\\''s $ecret; `value`' 'https://example.com/broker'",
      { silent: true },
    );
  });

  it("stops on an update failure and masks the password in verbose error messages", async () => {
    options = { ...options, update: true, verbose: true };
    const implementation = exec.getMockImplementation();
    exec.mockImplementation((command) =>
      command.startsWith("cf update-service-broker ")
        ? { code: 1, stdout: "", stderr: "Update failed" }
        : implementation(command),
    );
    expect(await api.process("key", options)).toBe(false);
    expect(exec).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith(
      "\"cf update-service-broker example-broker 'broker-user' '***' 'https://example.com/broker'\", code 1: Update failed",
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(options.password);
  });

  it("reports failure when the broker is absent after a successful update command", async () => {
    options.update = true;
    const implementation = exec.getMockImplementation();
    exec.mockImplementation((command) => {
      const result = implementation(command);
      if (command.startsWith("cf update-service-broker ")) {
        brokerExists = false;
      }
      return result;
    });
    expect(await api.process("key", options)).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Failed to update service broker"));
    expect(exec).toHaveBeenCalledTimes(4);
  });
});

function loadApi(dependencies) {
  const filename = require.resolve("../commands/api");
  const isolated = new Module(filename);
  const requireApi = createRequire(filename);
  isolated.filename = filename;
  isolated.require = (name) => (Object.hasOwn(dependencies, name) ? dependencies[name] : requireApi(name));
  isolated._compile(fs.readFileSync(filename, "utf8"), filename);
  return isolated.exports;
}

describe("API management", () => {
  const projectPath = (file) => path.join(process.cwd(), file);
  const mtaPath = projectPath("mta.yaml");
  const brokerPath = projectPath("srv/broker.json");
  const applicationPath = projectPath("srv/src/main/resources/application.yaml");
  const brokerConfig = {};
  let command;
  let options;
  let state;
  let exec;
  let log;
  let prompt;
  let open;
  let fetch;
  let writes;

  beforeAll(() => {
    prompt = vi.fn();
    prompt.hide = vi.fn();
    open = vi.fn();
    fetch = vi.fn();
    command = loadApi({
      "prompt-sync": () => prompt,
      openurl: { open },
      "node-fetch": { default: fetch },
      [brokerPath]: brokerConfig,
    });
  });

  beforeEach(() => {
    options = { server: "https://example.com", password: "secret" };
    brokerConfig.SBF_SERVICE_CONFIG = { example: {} };
    state = {
      mta: "modules:\n  - name: example-srv\n    type: nodejs\n    path: gen/srv\n",
      application: "sap-afc-sdk:\n  broker:\n    name: example\n",
      nodeBroker: false,
      brokerConfig,
      brokerExists: true,
      serviceExists: true,
      keys: ["example-api-key"],
      credentials: {
        url: "https://auth.example.com",
        clientid: "client",
        clientsecret: "secret",
        api: "https://example.com/api",
      },
      environment: { url: "https://auth.example.com", clientid: "internal-client", clientsecret: "internal-secret" },
      files: new Map(),
      responses: new Map(),
      calls: new Map(),
      httpExists: true,
    };
    prompt.mockReset().mockImplementation((message) => {
      if (message === "App name: ") {
        return "example-srv";
      }
      if (message === "Server URL: ") {
        return "prompt.example.com";
      }
      throw new Error(`Unexpected prompt: ${message}`);
    });
    prompt.hide.mockReset().mockReturnValue("prompt-password");
    open.mockReset();
    fetch.mockReset().mockResolvedValue({ ok: true, json: async () => ({ access_token: "oauth-token" }) });
    log = vi.spyOn(console, "log").mockImplementation(() => {});

    const existsSync = fs.existsSync;
    vi.spyOn(fs, "existsSync").mockImplementation((file) => {
      if (file === mtaPath) {
        return state.mta !== undefined;
      }
      if (file === brokerPath) {
        return state.nodeBroker;
      }
      if (file === applicationPath) {
        return state.application !== undefined;
      }
      if (file === projectPath("http")) {
        return state.httpExists;
      }
      return state.files.has(file) || existsSync(file);
    });
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((file, ...args) => {
      if (file === mtaPath) {
        return state.mta;
      }
      if (file === applicationPath) {
        return state.application;
      }
      return state.files.has(file) ? state.files.get(file) : readFileSync(file, ...args);
    });
    const readdirSync = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation((file, ...args) => {
      if (file === projectPath("http")) {
        if (!state.httpExists) {
          throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${file}'`), { code: "ENOENT" });
        }
        return [...state.files.keys()]
          .filter((name) => name.startsWith(file + path.sep))
          .map((name) => path.relative(file, name));
      }
      return readdirSync(file, ...args);
    });
    writes = vi.spyOn(fs, "writeFileSync").mockImplementation((file, content) => state.files.set(file, content));

    exec = vi.spyOn(shelljs, "exec").mockImplementation((cfCommand) => {
      const count = (state.calls.get(cfCommand) ?? 0) + 1;
      state.calls.set(cfCommand, count);
      if (state.failure?.command === cfCommand && count === (state.failure.occurrence ?? 1)) {
        return { code: 1, stdout: "", stderr: "CF command failed" };
      }
      if (state.responses.has(cfCommand)) {
        return { code: 0, stdout: state.responses.get(cfCommand), stderr: "" };
      }
      const service = `example${options.label ? `-${options.label}` : ""}-api`;
      const broker = `example${options.label ? `-${options.label}` : ""}-broker`;
      let stdout = "";
      if (cfCommand === "cf target") {
        stdout = "Logged in";
      } else if (cfCommand === "cf service-brokers") {
        stdout = state.brokerExists ? `${broker} https://example.com/broker` : "";
      } else if (/^cf (create|update)-service-broker /.test(cfCommand)) {
        state.brokerExists = true;
      } else if (cfCommand === "cf services") {
        stdout = state.serviceExists ? `${service} example standard ${broker}` : "";
      } else if (cfCommand.startsWith("cf create-service ")) {
        state.serviceExists = true;
      } else if (cfCommand === `cf service-keys ${service}`) {
        stdout = state.keys.join("\n");
      } else if (cfCommand.startsWith(`cf create-service-key ${service} `)) {
        state.keys.push(cfCommand.split(" ")[3]);
      } else if (cfCommand.startsWith(`cf service-key ${service} `)) {
        stdout = JSON.stringify(state.credentials, null, 2);
      } else if (cfCommand === "cf app example-srv") {
        stdout = "routes: deployed.example.com";
      } else if (cfCommand === "cf env example-srv") {
        stdout = JSON.stringify({ xsuaa: [{ credentials: state.environment }] }, null, 2);
      } else if (cfCommand.startsWith("cf delete-service-key -f ")) {
        state.keys = state.keys.filter((key) => key !== cfCommand.split(" ")[4]);
      } else if (cfCommand === `cf delete-service -f ${service}`) {
        state.serviceExists = false;
      } else if (cfCommand === `cf delete-service-broker -f ${broker}`) {
        state.brokerExists = false;
      } else if (cfCommand === "npx -y -p @sap/sbf hash-broker-password -b") {
        stdout = "Password:\ngenerated-password\nHash:\nsha256:generated-hash\n";
      } else {
        throw new Error(`Unexpected command: ${cfCommand}`);
      }
      return { code: 0, stdout, stderr: "" };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const run = () => command.process("key", options);
  const calls = () => exec.mock.calls.map(([cfCommand]) => cfCommand);
  const destination = (name = "example-api") =>
    JSON.parse(state.files.get(projectPath(`default-${name}.json`))).destination;

  describe("service keys and configuration", () => {
    it("prints existing API credentials without creating resources", async () => {
      expect(await run()).toBe(true);
      expect(calls()).toEqual([
        "cf target",
        "cf service-brokers",
        "cf services",
        "cf service-keys example-api",
        "cf service-key example-api example-api-key",
      ]);
      for (const line of [
        "name: example-api-key",
        "api: https://example.com/api",
        "auth: https://auth.example.com/oauth/token",
        "clientId: client",
        "clientSecret: secret",
      ]) {
        expect(log).toHaveBeenCalledWith(line);
      }
      expect(fetch).not.toHaveBeenCalled();
    });

    it("reads the service from Node.js broker configuration", async () => {
      state.nodeBroker = true;
      state.application = undefined;
      expect(await run()).toBe(true);
      expect(calls()).toContain("cf service-key example-api example-api-key");
    });

    it("finds broker configuration in later YAML documents", async () => {
      state.application = "spring: {}\n---\n" + state.application;
      expect(await run()).toBe(true);
      expect(calls()).toContain("cf services");
    });

    it("falls back from an empty Node.js service configuration to Java configuration", async () => {
      state.nodeBroker = true;
      state.brokerConfig.SBF_SERVICE_CONFIG = {};
      expect(await run()).toBe(true);
    });

    it.each([undefined, "spring: {}\n"])("rejects missing broker configuration: %s", async (application) => {
      state.application = application;
      expect(await run()).toBe(false);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("afc add broker"));
      expect(calls()).toEqual(["cf target"]);
    });

    it("creates a missing service instance and key before retrieving credentials", async () => {
      state.serviceExists = false;
      state.keys = [];
      expect(await run()).toBe(true);
      expect(calls()).toEqual([
        "cf target",
        "cf service-brokers",
        "cf services",
        "cf create-service -b example-broker example standard example-api",
        "cf services",
        "cf service-keys example-api",
        "cf create-service-key example-api example-api-key",
        "cf service-keys example-api",
        "cf service-key example-api example-api-key",
      ]);
    });

    it.each([
      ["named", "named"],
      [true, "123456"],
    ])("creates a new key with suffix %s", async (newOption, suffix) => {
      vi.spyOn(Date, "now").mockReturnValue(123456);
      options.new = newOption;
      expect(await run()).toBe(true);
      expect(calls()).toContain(`cf create-service-key example-api example-api-key-${suffix}`);
      expect(log).toHaveBeenCalledWith(`name: example-api-key-${suffix}`);
    });

    it("reuses an existing named key", async () => {
      options.new = "named";
      state.keys.push("example-api-key-named");
      expect(await run()).toBe(true);
      expect(calls().some((value) => value.startsWith("cf create-service-key"))).toBe(false);
    });

    it.each([
      [true, 365],
      [90, 90],
    ])("creates x509 service keys with validity %s", async (certificate, validity) => {
      options.certificate = certificate;
      state.keys = [];
      expect(await run()).toBe(true);
      const createCommand = calls().find((value) => value.startsWith("cf create-service-key"));
      expect(JSON.parse(createCommand.split(" -c '")[1].slice(0, -1))).toEqual({
        xsuaa: { "credential-type": "x509", x509: { "key-length": 2048, validity, "validity-type": "DAYS" } },
      });
    });

    it("prints certificate credentials and prefers the certificate authentication URL", async () => {
      state.credentials = {
        ...state.credentials,
        clientsecret: undefined,
        certurl: "https://cert.example.com",
        certificate: "certificate",
        key: "private-key",
      };
      expect(await run()).toBe(true);
      for (const line of [
        "auth: https://cert.example.com/oauth/token",
        "certificate: certificate",
        "key: private-key",
      ]) {
        expect(log).toHaveBeenCalledWith(line);
      }
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining("clientSecret:"));
    });

    it.each(["nodejs", "java"])("discovers the deployed route for %s applications", async (type) => {
      state.mta = `modules:\n  - name: example-srv\n    type: ${type}\n    path: ${type === "java" ? "srv" : "gen/srv"}\n`;
      state.brokerExists = false;
      delete options.server;
      expect(await run()).toBe(true);
      expect(calls()).toContain("cf app example-srv");
      expect(calls()).toContain(
        "cf create-service-broker example-broker 'broker-user' 'secret' 'https://deployed.example.com/broker' --space-scoped",
      );
      expect(prompt).not.toHaveBeenCalled();
    });

    it("prompts for the server and hidden password when creating a broker", async () => {
      state.mta = undefined;
      state.brokerExists = false;
      delete options.server;
      delete options.password;
      expect(await run()).toBe(true);
      expect(prompt).toHaveBeenCalledWith("Server URL: ");
      expect(prompt.hide).toHaveBeenCalledWith("Broker password: ");
      expect(calls()).toContain(
        "cf create-service-broker example-broker 'broker-user' 'prompt-password' 'https://prompt.example.com/broker' --space-scoped",
      );
    });
  });

  describe("CF failures", () => {
    it("includes the failed command and exit code in verbose errors", async () => {
      options.verbose = true;
      state.failure = { command: "cf target" };
      expect(await run()).toBe(false);
      expect(exec).toHaveBeenCalledWith("cf target", { silent: false });
      expect(log).toHaveBeenCalledWith('"cf target", code 1: CF command failed');
    });

    it.each(["failed app lookup", "no deployed route"])("prompts for the server after %s", async (reason) => {
      delete options.server;
      state.brokerExists = false;
      if (reason === "failed app lookup") {
        state.failure = { command: "cf app example-srv" };
      } else {
        state.responses.set("cf app example-srv", "No routes");
      }
      expect(await run()).toBe(true);
      expect(prompt).toHaveBeenCalledWith("Server URL: ");
      expect(calls()).toContain(
        "cf create-service-broker example-broker 'broker-user' 'secret' 'https://prompt.example.com/broker' --space-scoped",
      );
    });

    it.each(["key", "passcode", "internal", "reset"])("rejects an unauthenticated %s request", async (mode) => {
      options[mode] = true;
      state.failure = { command: "cf target" };
      expect(await run()).toBe(false);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("cf login"));
      expect(calls()).toEqual(["cf target"]);
    });

    it("rejects a target response ending in FAILED even with exit code zero", async () => {
      state.responses.set("cf target", "Not logged in\nFAILED\n");
      expect(await run()).toBe(false);
      expect(calls()).toEqual(["cf target"]);
    });

    it.each([
      ["cf service-brokers", 1],
      ["cf create-service-broker example-broker 'broker-user' 'secret' 'https://example.com/broker' --space-scoped", 1],
      ["cf service-brokers", 2],
      ["cf services", 1],
      ["cf create-service -b example-broker example standard example-api", 1],
      ["cf services", 2],
      ["cf service-keys example-api", 1],
      ["cf create-service-key example-api example-api-key", 1],
      ["cf service-keys example-api", 2],
      ["cf service-key example-api example-api-key", 1],
    ])("stops when %s fails on invocation %s", async (cfCommand, occurrence) => {
      state.brokerExists = false;
      state.serviceExists = false;
      state.keys = [];
      state.failure = { command: cfCommand, occurrence };
      expect(await run()).toBe(false);
      expect(calls().at(-1)).toBe(cfCommand);
      expect(log).toHaveBeenCalledWith("CF command failed");
    });

    it.each([
      ["cf service-brokers", "service broker"],
      ["cf services", "service"],
      ["cf service-keys example-api", "service key"],
    ])("reports resources missing after successful creation: %s", async (cfCommand, resource) => {
      state.responses.set(cfCommand, "");
      expect(await run()).toBe(false);
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`Failed to create ${resource} via command:`));
    });

    it.each(["url", "clientid"])("rejects credentials missing %s", async (field) => {
      delete state.credentials[field];
      expect(await run()).toBe(false);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("Failed to retrieve service key"));
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe("tokens and destinations", () => {
    it("warns when a destination is requested for certificate-only credentials", async () => {
      options.destination = true;
      delete state.credentials.clientsecret;
      state.credentials.certificate = "certificate";
      state.credentials.key = "key";
      await run();
      expect(log).toHaveBeenCalledWith("Destinations only supported for client secrets");
      expect(fetch).not.toHaveBeenCalled();
    });

    it.each(["token", "bearer"])("fetches and prints an OAuth %s using client-secret authentication", async (mode) => {
      options[mode] = true;
      expect(await run()).toBe(true);
      expect(fetch).toHaveBeenCalledWith("https://auth.example.com/oauth/token?grant_type=client_credentials", {
        method: "POST",
        headers: { Accept: "application/json", Authorization: `Basic ${btoa("client:secret")}` },
      });
      expect(log).toHaveBeenCalledWith(mode === "token" ? "oauth-token" : "Authorization: Bearer oauth-token");
      expect(log).not.toHaveBeenCalledWith("clientSecret: secret");
    });

    it("fetches an OAuth token using certificate authentication", async () => {
      options.token = true;
      state.credentials = {
        ...state.credentials,
        clientsecret: undefined,
        certurl: "https://cert.example.com",
        certificate: "cert\nline",
        key: "key\nline",
      };
      expect(await run()).toBe(true);
      const [url, request] = fetch.mock.calls[0];
      expect(url).toBe("https://cert.example.com/oauth/token");
      expect(request.agent.options).toMatchObject({ cert: "cert\nline", key: "key\nline" });
      expect(request.headers).toEqual({ "Content-type": "application/x-www-form-urlencoded" });
      expect(request.body.toString()).toBe("grant_type=client_credentials&client_id=client");
      expect(log).toHaveBeenCalledWith("oauth-token");
    });

    it.each(["rejected response", "missing access token", "missing authentication credentials"])(
      "reports token failures: %s",
      async (failure) => {
        options.token = true;
        if (failure === "rejected response") {
          fetch.mockResolvedValue({ ok: false, text: async () => "Unauthorized" });
        } else if (failure === "missing access token") {
          fetch.mockResolvedValue({ ok: true, json: async () => ({}) });
        } else {
          delete state.credentials.clientsecret;
        }
        expect(await run()).toBe(false);
        expect(log).toHaveBeenCalledWith("Failed to fetch OAuth token");
        expect(log).not.toHaveBeenCalledWith("oauth-token");
      },
    );

    it("propagates network errors during token requests", async () => {
      options.token = true;
      fetch.mockRejectedValue(new Error("Network unavailable"));
      await expect(run()).rejects.toThrow("Network unavailable");
    });

    it.each([
      [undefined, "https://example.com/api"],
      ["custom", "https://example.com/api/custom"],
    ])("writes JSON destinations for endpoint %s", async (endpoint, expectedUrl) => {
      options = { ...options, destination: true, endpoint };
      expect(await run()).toBe(true);
      expect(destination()).toEqual({
        Name: "example-api",
        tokenServiceURLType: "Dedicated",
        Type: "HTTP",
        clientId: "client",
        Authentication: "OAuth2ClientCredentials",
        clientSecret: "secret",
        tokenServiceURL: "https://auth.example.com/oauth/token",
        ProxyType: "Internet",
        URL: expectedUrl,
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    it("writes a labeled Job Scheduling Provider destination", async () => {
      options = { ...options, label: "test", jobscheduling: true, destination: true };
      state.keys = ["example-test-api-key"];
      expect(await run()).toBe(true);
      expect(destination("example-test-api")).toMatchObject({
        Name: "example-test-api",
        URL: "https://example.com/api/job-scheduling/v1",
      });
    });

    it("normalizes properties mode in the handler and writes a properties destination", async () => {
      options.properties = true;
      await command.handle.call({ opts: () => options }, "key");
      expect(options.destination).toBe(true);
      expect(state.files.get(projectPath("default-example-api.properties"))).toBe(
        "Name=example-api\ntokenServiceURLType=Dedicated\nType=HTTP\nclientId=client\nAuthentication=OAuth2ClientCredentials\nclientSecret=secret\ntokenServiceURL=https://auth.example.com/oauth/token\nProxyType=Internet\nURL=https://example.com/api\n",
      );
      expect(fetch).not.toHaveBeenCalled();
    });

    it("prints a clickable credential URL", async () => {
      options.url = true;
      expect(await run()).toBe(true);
      expect(log).toHaveBeenCalledWith(
        "url: https://client:secret@auth.example.com/oauth/token?grant_type=client_credentials",
      );
    });
  });

  describe("HTTP files", () => {
    it.each(["clear", "http"])("skips missing HTTP directories in %s mode", async (mode) => {
      options[mode] = true;
      state.httpExists = false;
      expect(await run()).toBe(true);
      expect(fs.readdirSync).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
    });

    it("preserves HTTP variables and comments without matching credentials", async () => {
      options.http = true;
      const file = projectPath("http/auth.cloud.http");
      const content = "@internalClientId=existing\n# {{internalClientId}}\n@unrelated=existing";
      state.files.set(file, content);
      expect(await run()).toBe(true);
      expect(state.files.get(file)).toBe(content);
      expect(writes).not.toHaveBeenCalled();
    });

    it("fills cloud HTTP files recursively and leaves local files unchanged", async () => {
      options.http = true;
      const cloud = projectPath("http/nested/provider.cloud.http");
      const local = projectPath("http/provider.local.http");
      state.files.set(
        cloud,
        "# {{api}}\n@host=placeholder\n@api=placeholder\n@auth=placeholder\n@clientId=placeholder\n@clientSecret=placeholder\n@token=placeholder\nGET {{api}}\n",
      );
      state.files.set(local, "@host=localhost");
      expect(await run()).toBe(true);
      expect(state.files.get(cloud)).toBe(
        "# https://example.com/api\n@host=example.com\n@api=https://example.com/api\n@auth=auth.example.com\n@clientId=client\n@clientSecret=secret\n@token=oauth-token\nGET {{api}}\n",
      );
      expect(state.files.get(local)).toBe("@host=localhost");
      expect(writes).toHaveBeenCalledTimes(1);
    });

    it("restores all HTTP variable placeholders without contacting CF", async () => {
      options.clear = true;
      const file = projectPath("http/auth.cloud.http");
      const defaults = {
        host: "<server host from cloud deployment>",
        api: "<api endpoint from cloud deployment>",
        auth: "<auth endpoint from cloud deployment>",
        clientId: "<xsuaa client id>",
        clientSecret: "<xsuaa client secret>",
        token: "<xsuaa token>",
        internalClientId: "<xsuaa internal client id>",
        internalClientSecret: "<xsuaa internal client secret>",
        internalToken: "<xsuaa intenral token>",
      };
      state.files.set(
        file,
        Object.keys(defaults)
          .map((name) => `@${name}=old`)
          .join("\n"),
      );
      expect(await run()).toBe(true);
      expect(state.files.get(file)).toBe(
        Object.entries(defaults)
          .map(([name, value]) => `@${name}=${value}`)
          .join("\n"),
      );
      expect(exec).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    });

    it("skips nonexistent cloud HTTP files", async () => {
      options.clear = true;
      fs.readdirSync.mockReturnValue(["missing.cloud.http"]);
      expect(await run()).toBe(true);
      expect(writes).not.toHaveBeenCalled();
    });
  });

  describe("passcodes and internal credentials", () => {
    it.each(["passcode", "internal"])("handles %s with a prompted app and no deployed route", async (mode) => {
      options[mode] = true;
      delete options.server;
      state.mta = "modules: []\n";
      state.responses.set("cf app example-srv", "No routes");
      expect(await run()).toBe(true);
      expect(prompt).toHaveBeenCalledWith("App name: ");
      expect(calls()).toEqual(["cf target", "cf app example-srv", "cf env example-srv"]);
    });

    it("fetches internal tokens with certificate credentials", async () => {
      options = { ...options, internal: true, token: true };
      state.environment = {
        ...state.environment,
        clientsecret: undefined,
        certurl: "https://cert.example.com",
        certificate: "certificate\nline",
        key: "key\nline",
      };
      expect(await run()).toBe(true);
      const [url, request] = fetch.mock.calls[0];
      expect(url).toBe("https://cert.example.com/oauth/token");
      expect(request.agent.options).toMatchObject({ cert: "certificate\nline", key: "key\nline" });
      expect(request.body.toString()).toBe("grant_type=client_credentials&client_id=internal-client");
    });

    it("prompts for an internal destination URL when the app has no route", async () => {
      options = { ...options, internal: true, destination: true };
      delete options.server;
      state.responses.set("cf app example-srv", "No routes");
      expect(await run()).toBe(true);
      expect(prompt).toHaveBeenCalledWith("Server URL: ");
      expect(destination("example-srv-internal-api").URL).toBe("https://prompt.example.com");
    });

    it("opens the authentication passcode page", async () => {
      options.passcode = true;
      expect(await run()).toBe(true);
      expect(open).toHaveBeenCalledWith("https://auth.example.com/passcode");
      expect(calls()).toEqual(["cf target", "cf env example-srv"]);
    });

    it.each(["passcode", "internal"])(
      "prompts for the app name when %s cannot identify the application",
      async (mode) => {
        options[mode] = true;
        state.mta = "modules: []\n";
        expect(await run()).toBe(true);
        expect(prompt).toHaveBeenCalledWith("App name: ");
        expect(calls()).toContain("cf env example-srv");
      },
    );

    it.each(["passcode", "internal"])("rejects %s outside CF projects", async (mode) => {
      options[mode] = true;
      state.mta = undefined;
      expect(await run()).toBe(false);
      expect(log).toHaveBeenCalledWith("Command only supported for CF apps");
      expect(open).not.toHaveBeenCalled();
    });

    it.each(["passcode", "internal"])("rejects failed environment retrieval for %s", async (mode) => {
      options[mode] = true;
      state.failure = { command: "cf env example-srv" };
      expect(await run()).toBe(false);
      expect(open).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    });

    it("rejects an environment without a passcode authentication URL", async () => {
      options.passcode = true;
      state.environment = {};
      expect(await run()).toBe(false);
      expect(open).not.toHaveBeenCalled();
    });

    it("prints internal credentials and a clickable token URL", async () => {
      options = { ...options, internal: true, url: true };
      expect(await run()).toBe(true);
      for (const line of [
        "url: https://auth.example.com/oauth/token",
        "clientId (internal): internal-client",
        "clientSecret (internal): internal-secret",
        "url (internal): https://internal-client:internal-secret@auth.example.com/oauth/token?grant_type=client_credentials",
      ]) {
        expect(log).toHaveBeenCalledWith(line);
      }
      expect(calls()).not.toContain("cf service-brokers");
    });

    it.each(["url", "clientid"])("rejects internal credentials missing %s", async (field) => {
      options.internal = true;
      delete state.environment[field];
      expect(await run()).toBe(false);
      expect(log).toHaveBeenCalledWith("Failed to retrieve internal credentials", { app: "example-srv" });
    });

    it.each(["token", "bearer"])("fetches the internal OAuth %s", async (mode) => {
      options = { ...options, internal: true, [mode]: true };
      expect(await run()).toBe(true);
      expect(fetch.mock.calls[0][1].headers.Authorization).toBe(`Basic ${btoa("internal-client:internal-secret")}`);
      expect(log).toHaveBeenCalledWith(mode === "token" ? "oauth-token" : "Authorization: Bearer oauth-token");
    });

    it("reports failure to fetch an internal token", async () => {
      options = { ...options, internal: true, token: true };
      fetch.mockResolvedValue({ ok: false, text: async () => "Unauthorized" });
      expect(await run()).toBe(false);
      expect(log).toHaveBeenCalledWith("Failed to fetch OAuth token");
    });

    it("prints internal certificate credentials and uses their authentication URL", async () => {
      options.internal = true;
      state.environment = {
        ...state.environment,
        clientsecret: undefined,
        certurl: "https://cert.example.com",
        certificate: "certificate",
        key: "private-key",
      };
      expect(await run()).toBe(true);
      expect(log).toHaveBeenCalledWith("url: https://cert.example.com/oauth/token");
      expect(log).toHaveBeenCalledWith("certificate (internal): certificate");
      expect(log).toHaveBeenCalledWith("key (internal): private-key");
    });

    it("writes internal credentials and tokens to HTTP files", async () => {
      options = { ...options, internal: true, http: true };
      const file = projectPath("http/auth.cloud.http");
      state.files.set(file, "@internalClientId=old\n@internalClientSecret=old\n@internalToken=old");
      expect(await run()).toBe(true);
      expect(state.files.get(file)).toBe(
        "@internalClientId=internal-client\n@internalClientSecret=internal-secret\n@internalToken=oauth-token",
      );
    });

    it("creates a labeled internal destination using the application URL", async () => {
      options = { ...options, internal: true, destination: true, label: "test" };
      expect(await run()).toBe(true);
      expect(destination("example-srv-test-internal-api")).toMatchObject({
        Name: "example-srv-test-internal-api",
        clientId: "internal-client",
        clientSecret: "internal-secret",
        URL: "https://example.com",
      });
    });
  });

  describe("generation, reset, and handler behavior", () => {
    it.each(["-r", "-x"])("resets labeled resources using %s without an HTTP directory", async (resetOption) => {
      const program = command.register(new commander.Command());
      program.parse(["key", "-l", "test", resetOption], { from: "user" });
      options = { ...options, ...program.opts() };
      state.httpExists = false;
      state.keys = ["example-test-api-key"];
      await command.handle.call({ opts: () => options }, "key");
      expect(calls()).toEqual([
        "cf target",
        "cf service-brokers",
        "cf services",
        "cf service-keys example-test-api",
        "cf delete-service-key -f example-test-api example-test-api-key",
        "cf delete-service -f example-test-api",
        "cf delete-service-broker -f example-test-broker",
      ]);
      expect(log).toHaveBeenCalledWith("Successfully reset API management.");
      expect(fs.readdirSync).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
    });

    it("resets an instance with no service keys", async () => {
      options.reset = true;
      state.keys = [];
      expect(await run()).toBe(true);
      expect(calls()).toContain("cf delete-service -f example-api");
      expect(calls().some((value) => value.startsWith("cf delete-service-key"))).toBe(false);
    });

    it("continues deleting the service and broker after a key deletion failure", async () => {
      options.reset = true;
      state.failure = { command: "cf delete-service-key -f example-api example-api-key" };
      expect(await run()).toBe(false);
      expect(calls().slice(-2)).toEqual([
        "cf delete-service -f example-api",
        "cf delete-service-broker -f example-broker",
      ]);
    });

    it("generates a password and prints the command needed after deployment", async () => {
      options.generate = true;
      expect(await run()).toBe(true);
      expect(calls()).toEqual(["npx -y -p @sap/sbf hash-broker-password -b"]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("afc api key -p 'generated-password'"));
    });

    it.each(["reset", "xreset"])("deletes all matching keys, the instance, and broker using %s", async (mode) => {
      options[mode] = true;
      state.keys.push("example-api-key-extra", "unrelated-key");
      expect(await run()).toBe(true);
      expect(calls().slice(3)).toEqual([
        "cf service-keys example-api",
        "cf delete-service-key -f example-api example-api-key",
        "cf delete-service-key -f example-api example-api-key-extra",
        "cf delete-service -f example-api",
        "cf delete-service-broker -f example-broker",
      ]);
      expect(state.keys).toEqual(["unrelated-key"]);
      expect(state.brokerExists).toBe(false);
    });

    it("treats a missing broker as an already completed reset without creating one", async () => {
      options = { ...options, reset: true, update: true };
      state.brokerExists = false;
      expect(await run()).toBe(true);
      expect(calls()).toEqual(["cf target", "cf service-brokers"]);
      expect(prompt.hide).not.toHaveBeenCalled();
    });

    it("deletes a broker without a service instance", async () => {
      options.reset = true;
      state.serviceExists = false;
      expect(await run()).toBe(true);
      expect(calls()).toEqual([
        "cf target",
        "cf service-brokers",
        "cf services",
        "cf delete-service-broker -f example-broker",
      ]);
    });

    it.each([
      "cf service-brokers",
      "cf services",
      "cf service-keys example-api",
      "cf delete-service-key -f example-api example-api-key",
      "cf delete-service -f example-api",
      "cf delete-service-broker -f example-broker",
    ])("reports reset failures for %s", async (cfCommand) => {
      options.reset = true;
      state.failure = { command: cfCommand };
      expect(await run()).toBe(false);
      expect(calls()).toContain(cfCommand);
      expect(log).toHaveBeenCalledWith("CF command failed");
    });

    it("rejects reset when broker configuration is absent", async () => {
      options.reset = true;
      state.application = undefined;
      expect(await run()).toBe(false);
      expect(calls()).toEqual(["cf target"]);
    });

    it("prints reset success through the handler", async () => {
      options.reset = true;
      await command.handle.call({ opts: () => options }, "key");
      expect(log).toHaveBeenCalledWith("Successfully reset API management.");
    });

    it("exits unsuccessfully when processing fails", async () => {
      state.failure = { command: "cf target" };
      const exit = vi.spyOn(process, "exit").mockImplementation(() => {});
      await command.handle.call({ opts: () => options }, "key");
      expect(exit).toHaveBeenCalledWith(-1);
      expect(log).not.toHaveBeenCalledWith("Successfully reset API management.");
    });

    it("rejects unsupported actions during argument parsing", () => {
      const program = command.register(new commander.Command()).exitOverride();
      program.configureOutput({ writeErr: () => {} });
      expect(() => program.parse(["unknown"], { from: "user" })).toThrow("Allowed choices are key");
      expect(exec).not.toHaveBeenCalled();
    });
  });
});
