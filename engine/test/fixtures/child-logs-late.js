export const meta = {
  name: 'child-logs-late',
  description: 'Waits a moment, then logs and returns',
}

await new Promise((r) => setTimeout(r, 60))
log('late word')
return 'late'
