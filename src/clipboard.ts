import { spawn } from 'node:child_process'

export function clipboardCommand(
  platform = process.platform
): { cmd: string; args: string[] } | null {
  if (platform === 'darwin') return { cmd: 'pbcopy', args: [] }
  if (platform === 'win32') return { cmd: 'clip', args: [] }
  if (platform === 'linux') return { cmd: 'wl-copy', args: [] }
  return null
}

export function clipboardWritesEnabled(): boolean {
  return !process.env.NODE_TEST_CONTEXT
}

function runCopy(cmd: string, args: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
    child.stdin?.end(text)
  })
}

export async function writeClipboard(text: string): Promise<boolean> {
  if (!clipboardWritesEnabled()) return false
  if (process.platform === 'darwin') {
    const script = `set the clipboard to ${JSON.stringify(text)}`
    return runCopy('osascript', ['-e', script], '')
  }
  const primary = clipboardCommand()
  if (primary && (await runCopy(primary.cmd, primary.args, text))) return true
  if (process.platform === 'linux') {
    return runCopy('xclip', ['-selection', 'clipboard'], text)
  }
  return false
}
