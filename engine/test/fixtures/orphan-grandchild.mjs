// Writes a line every 100 ms to the output it was handed, and ends itself after 20 s.
let n = 0
const t = setInterval(() => process.stdout.write(`tick ${n++}\n`), 100)
setTimeout(() => { clearInterval(t); process.exit(0) }, 20_000)
