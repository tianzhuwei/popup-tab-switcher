const { execFileSync } = require("child_process");
const path = require("path");

describe("Controller tab-return integration", () => {
  it("recovers across tab returns and acknowledges only mounted popups", () => {
    const projectRoot = path.resolve(__dirname, "../../..");
    // A child process isolates the client Solid module mapping from other tests.
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "test-fixtures/controller-opening.cjs"),
        projectRoot,
      ],
      { cwd: projectRoot, timeout: 15000, stdio: "pipe" }
    );
  }).timeout(16000);

  it("preserves tab-return behavior with Debug enabled and correlates safe traces", () => {
    const projectRoot = path.resolve(__dirname, "../../..");
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, "test-fixtures/controller-opening.cjs"),
        projectRoot,
        "debug",
      ],
      { cwd: projectRoot, timeout: 15000, stdio: "pipe" }
    );
  }).timeout(16000);
});
