import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, cp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))

/** Minimal glob matcher for bundle query specs like `@scope/pkg/package.json`. */
function matchesSpec(spec, name) {
  if (spec === name) return true
  if (spec.endsWith('/*')) return name.startsWith(spec.slice(0, -1))
  return false
}

test('dsh plugin --profile <name> add installs the local bundle and activates it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-tasks-home-'))
  // Copy the plugin into a temp directory so the profile points at a stable path.
  const source = join(home, 'plugin-src')
  await cp(repo, source, {
    recursive: true,
    filter: (path) => !path.includes('/.git') && !path.includes('/node_modules'),
  })
  const env = { ...process.env, DSH_HOME: home, HOME: process.env.HOME }
  const run = (args) => execFileSync('dsh', args, { env, encoding: 'utf8', cwd: home })

  // Install into an isolated profile named `tasks-test` (initialized from dsh's default base template).
  const addOut = run(['plugin', '--profile', 'tasks-test', 'add', `file:${source}`])
  assert.match(addOut + '', /dsh-tasks-plugin|Done|Progress/i)

  const profilePkg = JSON.parse(await readFile(join(home, 'profiles', 'tasks-test', 'package.json'), 'utf8'))
  assert.ok(profilePkg.dependencies['dsh-tasks-plugin'], 'dependency recorded in profile package.json')
  assert.ok(profilePkg.dsh.profile.bundles.includes('dsh-tasks-plugin'), 'bundle selected in profile bundles')

  const installed = JSON.parse(await readFile(join(home, 'profiles', 'tasks-test', 'node_modules', 'dsh-tasks-plugin', 'package.json'), 'utf8'))
  assert.equal(installed.name, 'dsh-tasks-plugin')

  // The dump-config composition must contain the plugin row from cordis.patch.yml.
  const dump = run(['--profile', 'tasks-test', '--dump-config'])
  assert.match(dump, /- id: dsh-tasks-plugin/)
  assert.match(dump, /name: dsh-tasks-plugin/)
})
