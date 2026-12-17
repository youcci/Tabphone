from pathlib import Path
import re,statistics,sys
exec(Path('span/report.py').read_text())
s=Path('pathentry/report.md').read_text()
def paragraph(prefix,body):
 global s
 a=s.index(prefix)
 b=s.index('\n\n',a)
 s=s[:a]+body+s[b:]
paragraph('New checkpoints can carry',"""When the cores stop, each worker collects the guest instruction addresses and translation flags of its compiled regions before releasing the JIT. The main worker merges those lists with its own, sorts and removes duplicates. At the next parallel start, the workers receive both restored hints and the starts learned since restore. A checkpoint keeps the starts learned in this session. A restored hint that was never compiled can then fall out. Both the secondary workers' shared hint list and the checkpoint sample across sorted addresses if the list exceeds 131,072 entries. This keeps high addresses, including kernel code, represented.

On the first visit to a hinted region the JIT checks the current mapping and translates from the current guest memory. A checkpoint carries no compiled Wasm or worker-specific module handles. The save format has not changed. Old checkpoints can be opened as before. To capture new hints, use your usual apps, return Home and save a new checkpoint.""")
s=s.replace('Run the stricter timing check on the settled checkpoint',"""For a separate checkpoint test, set `RESAVE=1 WEBGPU=1` on the same command with the four-core compact Home Screen. After the round trip, the test downloads the checkpoint into a new private temporary directory, checks its sorted nine-byte hint records, stops the VM, selects the three system files with the new checkpoint and repeats the interaction. Allow space for the browser download and a temporary copy. The test removes its copy when finished and leaves the input files unchanged.

Run the stricter timing check on the settled checkpoint""")
s=s.replace('cargo test --locked -p vetro-machine --lib -- cold_fetch','cargo test --locked --release -p vetro-machine --test hot_hint\ncargo test --locked -p vetro-machine --lib -- worker_hint workers_return cold_fetch')
s=s.replace('1. Profile SpringBoard between [event dispatch and matching window geometry](#from-touch-delivery-to-window-motion). Count repeated transitions from generated Wasm to the interpreter. Identify which ones can stay in Wasm across a whole sequence of calls while preserving memory access checks, exceptions, interrupts and the instruction budget.',"""1. Measure elapsed time at [SpringBoard returns to uncompiled code](#where-springboard-leaves-the-jit). Separate the cost of switching execution modes from the cost of interpreting the returned-to code. Test a small cache of decoded return blocks with the same memory, interrupt and budget checks. Compiling past every call already failed to improve the full interaction.""")
extra=Path('span/hints.md').read_text()+"""The all-core list lowered the sample median for reopening Clock by 315 ms. Home took 29 ms longer. In the first trip after each restore, opening motion began 181 ms later with all-core hints. These small samples do not establish a consistent latency gain. The build keeps all-core collection because it preserves regions that were otherwise lost whenever guest work moved between CPUs. The original, unchanged settled checkpoint remains the default.

"""+Path('span/draft.md').read_text()
s=s.replace('### From touch delivery to window motion',extra+'### From touch delivery to window motion')
Path('span/draft-report.md').write_text(s)
