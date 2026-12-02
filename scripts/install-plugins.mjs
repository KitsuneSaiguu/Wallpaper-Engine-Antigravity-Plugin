import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function resolvePluginsDir() {
  const args = process.argv.slice(2);
  const idx = args.indexOf('--plugins-dir');
  if (idx >= 0 && args[idx + 1]) {
    return path.resolve(args[idx + 1]);
  }
  const envConfigDir = process.env.AGY_GEMINI_CONFIG_DIR?.trim();
  if (envConfigDir) {
    return path.join(path.resolve(envConfigDir), 'plugins');
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins');
}

function safeRmSync(targetPath) {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
    return true;
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
      return false;
    }
    throw err;
  }
}

function copyFileEnsured(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required source file: ${src}`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyDirClean(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing required source directory: ${srcDir}`);
  }
  const removed = safeRmSync(destDir);
  if (!removed && fs.existsSync(destDir)) {
    const expected = new Set(fs.readdirSync(srcDir));
    for (const entry of fs.readdirSync(destDir)) {
      if (!expected.has(entry)) {
        safeRmSync(path.join(destDir, entry));
      }
    }
  }
  fs.mkdirSync(destDir, { recursive: true });
  fs.cpSync(srcDir, destDir, { recursive: true, force: true });
}

function copyNodeModulesClosure(repoRoot, destNodeModules) {
  const srcNodeModules = path.join(repoRoot, 'node_modules');
  const pkgJsonPath = path.join(repoRoot, 'package.json');
  if (!fs.existsSync(srcNodeModules)) {
    throw new Error(`Missing node_modules at ${srcNodeModules}. Run "npm install" first.`);
  }

  safeRmSync(destNodeModules);
  fs.mkdirSync(destNodeModules, { recursive: true });

  const rootPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const queue = Object.keys(rootPkg.dependencies || {});
  const visited = new Set();

  while (queue.length > 0) {
    const depName = queue.shift();
    if (!depName || visited.has(depName)) continue;
    visited.add(depName);

    const parts = depName.split('/');
    const srcPkgDir = path.join(srcNodeModules, ...parts);
    const destPkgDir = path.join(destNodeModules, ...parts);
    if (!fs.existsSync(srcPkgDir)) {
      throw new Error(`Missing runtime dependency "${depName}" in ${srcNodeModules}. Run "npm install" first.`);
    }
    fs.mkdirSync(path.dirname(destPkgDir), { recursive: true });
    fs.cpSync(srcPkgDir, destPkgDir, { recursive: true, force: true });

    const depPkgJson = path.join(srcPkgDir, 'package.json');
    if (fs.existsSync(depPkgJson)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(depPkgJson, 'utf8'));
        const nextDeps = {
          ...(parsed.dependencies || {}),
          ...(parsed.optionalDependencies || {}),
        };
        for (const subDep of Object.keys(nextDeps)) {
          const subSrc = path.join(srcNodeModules, ...subDep.split('/'));
          if (!visited.has(subDep) && fs.existsSync(subSrc)) {
            queue.push(subDep);
          }
        }
      } catch {
        // Ignore malformed package.json in transitive deps
      }
    }
  }
}

function ensureBundlesBuilt(forceBuild) {
  const clientBundle = path.join(REPO_ROOT, 'dist', 'client-bundle.js');
  const glassBundle = path.join(REPO_ROOT, 'dist', 'glass-bundle.js');
  if (forceBuild || !fs.existsSync(clientBundle) || !fs.existsSync(glassBundle)) {
    const buildScript = path.join(REPO_ROOT, 'scripts', 'build.mjs');
    if (!fs.existsSync(buildScript)) {
      throw new Error(`Missing build script: ${buildScript}`);
    }
    execFileSync(process.execPath, [buildScript], { cwd: REPO_ROOT, stdio: 'inherit' });
  }
}

function cleanMainPluginObsolete(mainDestDir) {
  const obsoletePaths = [
    'ui',
    path.join('sidecars', 'studio'),
    'icon.png',
    'LICENSE',
    'README.md',
    'package.json',
  ];
  for (const rel of obsoletePaths) {
    safeRmSync(path.join(mainDestDir, rel));
  }
}

function cleanGlassPluginObsolete(glassDestDir) {
  const obsoletePaths = [
    'ui',
    path.join('sidecars', 'studio'),
    'src',
    'icon.png',
    'LICENSE',
    'README.md',
    'package.json',
  ];
  for (const rel of obsoletePaths) {
    safeRmSync(path.join(glassDestDir, rel));
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  const uninstall = args.has('--uninstall');
  const forceBuild = args.has('--build');
  const pluginsDir = resolvePluginsDir();

  const mainDestDir = path.join(pluginsDir, 'wallpaper-engine');
  const glassDestDir = path.join(pluginsDir, 'wallpaper-engine-glass');

  if (uninstall) {
    fs.rmSync(mainDestDir, { recursive: true, force: true });
    fs.rmSync(glassDestDir, { recursive: true, force: true });
    console.log(`[install-plugins] Uninstalled wallpaper-engine and wallpaper-engine-glass from ${pluginsDir}`);
    return;
  }

  ensureBundlesBuilt(forceBuild);

  // 1. Install main plugin: wallpaper-engine
  fs.mkdirSync(mainDestDir, { recursive: true });
  cleanMainPluginObsolete(mainDestDir);

  copyFileEnsured(
    path.join(REPO_ROOT, 'plugins', 'wallpaper-engine', 'plugin.json'),
    path.join(mainDestDir, 'plugin.json')
  );
  copyFileEnsured(
    path.join(REPO_ROOT, 'assets', 'logo.png'),
    path.join(mainDestDir, 'assets', 'logo.png')
  );
  copyDirClean(
    path.join(REPO_ROOT, 'plugins', 'wallpaper-engine', 'sidecars', 'daemon'),
    path.join(mainDestDir, 'sidecars', 'daemon')
  );
  copyDirClean(
    path.join(REPO_ROOT, 'server'),
    path.join(mainDestDir, 'server')
  );
  copyDirClean(
    path.join(REPO_ROOT, 'shared'),
    path.join(mainDestDir, 'shared')
  );
  copyFileEnsured(
    path.join(REPO_ROOT, 'dist', 'client-bundle.js'),
    path.join(mainDestDir, 'dist', 'client-bundle.js')
  );
  copyFileEnsured(
    path.join(REPO_ROOT, 'package.json'),
    path.join(mainDestDir, 'package.json')
  );
  copyNodeModulesClosure(REPO_ROOT, path.join(mainDestDir, 'node_modules'));

  // 2. Install independent liquid glass subpackage: wallpaper-engine-glass
  fs.mkdirSync(glassDestDir, { recursive: true });
  cleanGlassPluginObsolete(glassDestDir);

  copyFileEnsured(
    path.join(REPO_ROOT, 'packages', 'wallpaper-engine-glass', 'plugin.json'),
    path.join(glassDestDir, 'plugin.json')
  );
  copyFileEnsured(
    path.join(REPO_ROOT, 'assets', 'logo.png'),
    path.join(glassDestDir, 'assets', 'logo.png')
  );
  copyDirClean(
    path.join(REPO_ROOT, 'packages', 'wallpaper-engine-glass', 'sidecars', 'glass'),
    path.join(glassDestDir, 'sidecars', 'glass')
  );
  copyFileEnsured(
    path.join(REPO_ROOT, 'dist', 'glass-bundle.js'),
    path.join(glassDestDir, 'dist', 'glass-bundle.js')
  );

  console.log(`[install-plugins] Installed self-contained plugins to:`);
  console.log(`  - ${mainDestDir}`);
  console.log(`  - ${glassDestDir}`);
}

main();
