# mop as a Nix flake: the slopmop CLI, the mop plugin for Claude Code and Codex, and a Home
# Manager module that installs both.
#
#   packages.<system>.slopmop   the CLI (also `default`), built from this checkout
#   packages.<system>.plugin    plugins/mop, with every `npx -y slopmop` pointing at that build
#   homeManagerModules.default  programs.mop: the plugin for Claude Code and Codex, slopmop on PATH
#   checks.<system>             the test suite, and a lint run with the built CLI
#
# The plugin calls the slopmop built from the same commit, so the skills and the CLI always match
# and nothing is fetched from npm while a mop runs.
{
  description = "mop: slop mops for Claude Code and Codex, and the slopmop CLI they run";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAllSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      packagesFor = pkgs:
        let
          nodejs = pkgs.nodejs_24;
          # packageManager pins pnpm 12, but pnpm 12 ships only as a native binary per platform,
          # which nixpkgs does not build. pnpm 11 reads the same lockfile.
          pnpm = pkgs.pnpm_11;

          slopmop = pkgs.stdenv.mkDerivation (finalAttrs: {
            pname = "slopmop";
            version = (lib.importJSON ./package.json).version;

            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./package.json
                ./pnpm-lock.yaml
                ./pnpm-workspace.yaml
                ./tsconfig.json
                ./tsdown.config.ts
                ./bin
                ./src
                ./test
                # pnpm reads every workspace manifest, even when it installs only slopmop.
                ./packages/eve/package.json
              ];
            };

            pnpmWorkspaces = [ "slopmop" ];
            pnpmDeps = pkgs.fetchPnpmDeps {
              inherit (finalAttrs) pname version src pnpmWorkspaces;
              inherit pnpm;
              fetcherVersion = 4;
              # Changes whenever pnpm-lock.yaml does. Set it to "" and build to get the new one.
              hash = "sha256-ElA/PPoyf+Apufar9ZHFsIMo6f77kdTyjmw/6wY1cB8=";
            };

            nativeBuildInputs = [ nodejs pnpm pkgs.pnpmConfigHook pkgs.makeWrapper ];

            buildPhase = ''
              runHook preBuild
              pnpm build
              runHook postBuild
            '';

            doCheck = true;
            nativeCheckInputs = [ pkgs.git ];
            checkPhase = ''
              runHook preCheck
              pnpm test
              runHook postCheck
            '';

            installPhase = ''
              runHook preInstall
              rm -rf node_modules
              pnpm --filter slopmop install --prod --offline --frozen-lockfile --ignore-scripts
              mkdir -p $out/lib/slopmop $out/bin
              cp -r package.json dist node_modules $out/lib/slopmop/
              makeWrapper ${lib.getExe nodejs} $out/bin/slopmop \
                --add-flags $out/lib/slopmop/dist/slopmop.mjs
              runHook postInstall
            '';

            meta = {
              description = "A strict, layered ESLint harness for cleaning up what a branch changed";
              homepage = "https://github.com/zico-io/mop";
              license = lib.licenses.mit;
              mainProgram = "slopmop";
            };
          });

          # Named mop, at the CLI's version: Home Manager's Codex module names the plugin from these.
          plugin = pkgs.runCommandLocal "mop-${slopmop.version}" {
            pname = "mop";
            inherit (slopmop) version;
          } ''
            cp -r ${./plugins/mop} $out
            chmod -R u+w $out
            find $out -name '*.md' -exec sed -i -E 's|npx -y slopmop(@latest)?|${lib.getExe slopmop}|g' {} +
            if grep -rn 'npx -y slopmop' $out; then
              echo "mop-plugin: a skill still runs slopmop through npx" >&2
              exit 1
            fi
          '';
        in
        { inherit slopmop plugin; default = slopmop; };
    in
    {
      packages = forAllSystems packagesFor;

      homeManagerModules.default = { config, lib, pkgs, ... }:
        let
          cfg = config.programs.mop;
          packages = self.packages.${pkgs.stdenv.hostPlatform.system};
        in
        {
          options.programs.mop = {
            enable = lib.mkEnableOption "mop, the slop mops, and the slopmop CLI";
            claudeCode = lib.mkOption {
              type = lib.types.bool;
              default = config.programs.claude-code.enable;
              defaultText = lib.literalExpression "config.programs.claude-code.enable";
              description = "Whether to install the mop plugin in Claude Code.";
            };
            codex = lib.mkOption {
              type = lib.types.bool;
              default = config.programs.codex.enable;
              defaultText = lib.literalExpression "config.programs.codex.enable";
              description = "Whether to install the mop plugin in Codex.";
            };
          };

          config = lib.mkIf cfg.enable (lib.mkMerge [
            { home.packages = [ packages.slopmop ]; }
            (lib.mkIf cfg.claudeCode { programs.claude-code.plugins.mop = packages.plugin; })
            (lib.mkIf cfg.codex {
              programs.codex.plugins = [ packages.plugin ];
              # Codex counts a plugin Home Manager only links as not installed and loads none of
              # its skills, so each switch installs it from the marketplace Home Manager writes.
              home.activation.mopCodexPlugin =
                lib.hm.dag.entryAfter [ "linkGeneration" "codexMutableSettings" ] ''
                  run ${lib.getExe config.programs.codex.package} plugin add mop@home-manager >/dev/null \
                    || echo "mop: Codex did not install it; run: codex plugin add mop@home-manager"
                '';
            })
          ]);
        };

      checks = forAllSystems (pkgs:
        let packages = self.packages.${pkgs.stdenv.hostPlatform.system};
        in {
          inherit (packages) slopmop plugin;
          # The built CLI loads every ESLint plugin it ships and lints a file. lint runs in a git
          # repository, so the check makes one.
          lint = pkgs.runCommandLocal "slopmop-lint" { nativeBuildInputs = [ pkgs.git ]; } ''
            cp -r ${./.} repo && chmod -R u+w repo && cd repo
            git init -q
            MOP_TELEMETRY=0 HOME=$TMPDIR ${lib.getExe packages.slopmop} lint --json src/judge.ts > findings.json
            grep -q '"rule"' findings.json
            touch $out
          '';
        });
    };
}
