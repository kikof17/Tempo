const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const yaml = require("js-yaml");

test("Windows release metadata matches the installer and GitHub provider", () => {
  const root = path.join(__dirname, "..");
  const version = require(path.join(root, "package.json")).version;
  const metadata = yaml.load(fs.readFileSync(path.join(root, "release", "latest.yml"), "utf8"));
  const provider = yaml.load(fs.readFileSync(path.join(root, "release", "win-unpacked", "resources", "app-update.yml"), "utf8"));
  const name = `tempo-tracker-Setup-${version}.exe`;
  const installer = fs.readFileSync(path.join(root, "release", name));
  const hash = crypto.createHash("sha512").update(installer).digest("base64");
  assert.equal(metadata.version, version);
  assert.equal(metadata.path, name);
  assert.equal(metadata.sha512, hash);
  assert.equal(metadata.files[0].url, name);
  assert.equal(metadata.files[0].sha512, hash);
  assert.equal(metadata.files[0].size, installer.length);
  assert.equal(provider.provider, "github");
  assert.equal(provider.owner, "kikof17");
  assert.equal(provider.repo, "Tempo");
});