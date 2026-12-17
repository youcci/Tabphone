from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/helper.rs')
s=src.read_text().replace('//! that the regions do not translate inline are executed by the interpreter\n//! itself', '//! that the regions do not translate inline normally use the interpreter\n//! itself').replace('//! denormals, FZ, DN).','//! denormals, FZ, DN). Selected finite FP16 operations have an exact\n//! fast path here with differential tests against that interpreter.')
s=s.replace('/// `env.simd(state, word, x, nzcv)',Path('accel/half.rs').read_text()+'/// `env.simd(state, word, x, nzcv)')
s=s.replace('    SCRATCH.with_borrow_mut(|cpu| {','''    if !profiling && let SimdInsn::Fp(op)=i && rd32(st,off::FPCR)==0 && half_vector(st,op) {
        return 0;
    }
    SCRATCH.with_borrow_mut(|cpu| {''')
assert 'fn half_vector(' in s
s=s.rstrip()[:-1]+Path('accel/halftests.rs').read_text()+'}\n'
src.write_text(s)
