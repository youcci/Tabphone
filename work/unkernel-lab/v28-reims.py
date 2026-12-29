# SPDX-License-Identifier: GPL-3.0-or-later
"""Tabphone v28 guest Metal bundle (reims-vgpu) patches layered cleanly on top
of work/virtual-metal/vendor/reims.

Independently toggleable via environment flags (default 1):
  V28_REIMS_MEMCPY=1       Carryseed patch 0050 (12625ac4f5): bulk whole-row
                           memcpy per image in RgfxTextureLayout::copyRegion
                           when x0 == 0 && copyRowBytes == rowBytes == bytesPerRow.
  V28_REIMS_RECLAIM_QBUF=1 iDroid #4797 (f7ba04c80c): register RgfxBodyPool and
                           RgfxUploadPool as RgfxRegion::QueueCache instances so
                           guest shared-region exhaustion reclaims idle message
                           blocks and upload chunks before failing allocation.
"""
import os
import sys
from pathlib import Path

root = Path(sys.argv[1])
src = root / 'guest' / 'bundle' / 'src'


def flag(name: str) -> bool:
    return os.environ.get(name, '1') != '0'


def patch_file(name: str, *edits: tuple[str, str]) -> None:
    p = src / name
    s = p.read_text()
    for idx, (old, new) in enumerate(edits):
        cnt = s.count(old)
        assert cnt == 1, f"{name} edit #{idx}: expected 1 match, got {cnt}:\n{old[:240]!r}"
        s = s.replace(old, new, 1)
    p.write_text(s)


applied = []

if flag('V28_REIMS_MEMCPY'):
    patch_file(
        'RgfxTexture.mm',
        (
            '\tconst uint64_t blocksWide = (region.size.width + _block.width - 1) / _block.width;\n'
            '\tconst uint64_t blocksHigh = (region.size.height + _block.height - 1) / _block.height;\n'
            '\tuint8_t *level0 = memory + [self offsetOfSlice:slice level:level];\n'
            '\tfor (NSUInteger z = 0; z < region.size.depth; z++) {\n'
            '\t\tuint8_t *image = level0 + (region.origin.z + z) * rowBytes * rows;\n'
            '\t\tfor (uint64_t y = 0; y < blocksHigh; y++) {\n'
            '\t\t\tuint8_t *in = image + (y0 + y) * rowBytes + x0 * _block.bytes;\n'
            '\t\t\tuint8_t *out = linear + z * bytesPerImage + y * bytesPerRow;\n'
            '\t\t\tif (toLinear)\n'
            '\t\t\t\tstd::memcpy(out, in, blocksWide * _block.bytes);\n'
            '\t\t\telse\n'
            '\t\t\t\tstd::memcpy(in, out, blocksWide * _block.bytes);\n'
            '\t\t}\n'
            '\t}',
            '\tconst uint64_t blocksWide = (region.size.width + _block.width - 1) / _block.width;\n'
            '\tconst uint64_t blocksHigh = (region.size.height + _block.height - 1) / _block.height;\n'
            '\tconst uint64_t copyRowBytes = blocksWide * _block.bytes;\n'
            '\tconst bool contiguous = (x0 == 0 && copyRowBytes == rowBytes && bytesPerRow == rowBytes);\n'
            '\tuint8_t *level0 = memory + [self offsetOfSlice:slice level:level];\n'
            '\tfor (NSUInteger z = 0; z < region.size.depth; z++) {\n'
            '\t\tuint8_t *image = level0 + (region.origin.z + z) * rowBytes * rows;\n'
            '\t\tif (contiguous) {\n'
            '\t\t\tuint8_t *in = image + y0 * rowBytes;\n'
            '\t\t\tuint8_t *out = linear + z * bytesPerImage;\n'
            '\t\t\tif (toLinear)\n'
            '\t\t\t\tstd::memcpy(out, in, blocksHigh * rowBytes);\n'
            '\t\t\telse\n'
            '\t\t\t\tstd::memcpy(in, out, blocksHigh * rowBytes);\n'
            '\t\t\tcontinue;\n'
            '\t\t}\n'
            '\t\tfor (uint64_t y = 0; y < blocksHigh; y++) {\n'
            '\t\t\tuint8_t *in = image + (y0 + y) * rowBytes + x0 * _block.bytes;\n'
            '\t\t\tuint8_t *out = linear + z * bytesPerImage + y * bytesPerRow;\n'
            '\t\t\tif (toLinear)\n'
            '\t\t\t\tstd::memcpy(out, in, copyRowBytes);\n'
            '\t\t\telse\n'
            '\t\t\t\tstd::memcpy(in, out, copyRowBytes);\n'
            '\t\t}\n'
            '\t}',
        ),
    )
    applied.append('V28_REIMS_MEMCPY')

if flag('V28_REIMS_RECLAIM_QBUF'):
    patch_file(
        'RgfxRegion.hpp',
        (
            '#include <cstdint>\n'
            '#include <map>\n'
            '#include <mutex>',
            '#include <cstdint>\n'
            '#include <map>\n'
            '#include <memory>\n'
            '#include <mutex>',
        ),
        (
            '\ttypedef bool (*ReclaimFn)(void *context);\n'
            '\tvoid setReclaim(ReclaimFn reclaim, void *context);',
            '\ttypedef bool (*ReclaimFn)(void *context);\n'
            '\tvoid setReclaim(ReclaimFn reclaim, void *context);\n'
            '\n'
            '\tstruct QueueCache {\n'
            '\t\tvirtual bool reclaim() = 0;\n'
            '\t\tvirtual ~QueueCache() = default;\n'
            '\t};\n'
            '\tvoid addQueueCache(const std::shared_ptr<QueueCache> &cache);',
        ),
        (
            '\tReclaimFn m_reclaim = nullptr; // the process\'s blocks kept for reuse, where set (the slabs)\n'
            '\tvoid *m_reclaimContext = nullptr;',
            '\tReclaimFn m_reclaim = nullptr; // the process\'s blocks kept for reuse, where set (the slabs)\n'
            '\tvoid *m_reclaimContext = nullptr;\n'
            '\tstd::vector<std::weak_ptr<QueueCache>> m_queueCaches;',
        ),
    )
    patch_file(
        'RgfxRegion.cpp',
        (
            '#include <cstring>',
            '#include <algorithm>\n'
            '#include <cstring>',
        ),
        (
            'bool RgfxRegion::reclaimed()\n'
            '{\n'
            '\treturn m_reclaim != nullptr && m_reclaim(m_reclaimContext);\n'
            '}',
            'void RgfxRegion::addQueueCache(const std::shared_ptr<QueueCache> &cache)\n'
            '{\n'
            '\tstd::lock_guard<std::mutex> guard(m_lock);\n'
            '\tauto &all = m_queueCaches;\n'
            '\tall.erase(std::remove_if(all.begin(), all.end(), [](const auto &c) { return c.expired(); }),\n'
            '\t          all.end());\n'
            '\tall.push_back(cache);\n'
            '}\n'
            '\n'
            'bool RgfxRegion::reclaimed()\n'
            '{\n'
            '\tstd::vector<std::weak_ptr<QueueCache>> caches;\n'
            '\t{\n'
            '\t\tstd::lock_guard<std::mutex> guard(m_lock);\n'
            '\t\tcaches = m_queueCaches;\n'
            '\t}\n'
            '\tbool freed = false;\n'
            '\tfor (auto &weak : caches) {\n'
            '\t\tif (auto cache = weak.lock())\n'
            '\t\t\tfreed |= cache->reclaim();\n'
            '\t}\n'
            '\treturn (m_reclaim != nullptr && m_reclaim(m_reclaimContext)) || freed;\n'
            '}',
        ),
    )
    patch_file(
        'RgfxSerializer.hpp',
        (
            '\tuint64_t stamp() const;\n'
            '\t/// Runs `after` once every buffer committed up to `stamp` is done:',
            '\tuint64_t stamp() const;\n'
            '\t/// Whether a destroy requested now would wait for a command buffer.\n'
            '\tbool wouldDefer() const;\n'
            '\t/// Runs `after` once every buffer committed up to `stamp` is done:',
        ),
        (
            '\tvoid commandBufferDone(uint64_t serial) { m_retires.completed(serial); }',
            '\tvoid commandBufferDone(uint64_t serial) { m_retires.completed(serial); }\n'
            '\t/// A snapshot for cache eviction only. Destruction always takes its own stamp.\n'
            '\tbool wouldDeferGiveBack() const { return m_retires.wouldDefer(); }',
        ),
    )
    patch_file(
        'RgfxSerializer.cpp',
        (
            'uint64_t RgfxRetireGate::stamp() const\n'
            '{\n'
            '\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\treturn m_last;\n'
            '}',
            'uint64_t RgfxRetireGate::stamp() const\n'
            '{\n'
            '\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\treturn m_last;\n'
            '}\n'
            '\n'
            'bool RgfxRetireGate::wouldDefer() const\n'
            '{\n'
            '\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\treturn !m_closed && !m_inFlight.empty();\n'
            '}',
        ),
    )
    patch_file(
        'RgfxUploads.h',
        (
            '#include "RgfxEncoder.hpp"',
            '#include "RgfxEncoder.hpp"\n'
            '#include "RgfxRegion.hpp"',
        ),
        (
            'class RgfxUploadPool {',
            'class RgfxUploadPool : public RgfxRegion::QueueCache {',
        ),
        (
            '\t/// Takes back chunks a command buffer is done with.\n'
            '\tvoid giveBack(std::vector<RgfxUploadChunk> &chunks);',
            '\t/// Takes back chunks a command buffer is done with.\n'
            '\tvoid giveBack(std::vector<RgfxUploadChunk> &chunks, bool delivering = false);\n'
            '\tvoid delivered();\n'
            '\tbool reclaim() override;',
        ),
        (
            '\tstd::vector<RgfxUploadChunk> m_free;\n'
            '\tuint64_t m_made = 0;',
            '\tstd::vector<RgfxUploadChunk> m_free;\n'
            '\tsize_t m_delivering = 0;\n'
            '\tuint64_t m_made = 0;',
        ),
        (
            'class RgfxBodyPool final : public RgfxMessageBlocks {',
            'class RgfxBodyPool final : public RgfxMessageBlocks, public RgfxRegion::QueueCache {',
        ),
        (
            '\texplicit RgfxBodyPool(RgfxRegion *region);\n'
            '\t~RgfxBodyPool();',
            '\texplicit RgfxBodyPool(RgfxRegion *region);\n'
            '\t~RgfxBodyPool() override;',
        ),
        (
            '\tvoid giveBack(const RgfxBodyBlock &block) override;\n'
            '\t/// How many blocks the pool has made (diagnostics and tests).',
            '\tvoid giveBack(const RgfxBodyBlock &block) override;\n'
            '\tbool reclaim() override;\n'
            '\t/// How many blocks the pool has made (diagnostics and tests).',
        ),
        (
            '\t/// Gives every chunk taken back to the pool: the host is done reading them. A cursor\'s run\n'
            '\t/// taken before it is the pool\'s again, and the cursor\'s next put takes another.\n'
            '\tvoid giveBack();',
            '\t/// Gives every chunk taken back to the pool: the host is done reading them. A cursor\'s run\n'
            '\t/// taken before it is the pool\'s again, and the cursor\'s next put takes another.\n'
            '\tvoid giveBack();\n'
            '\t/// The command buffer has released the bindings it held through its handlers.\n'
            '\tvoid delivered();',
        ),
        (
            '\tstd::shared_ptr<RgfxUploadPool> m_pool;\n'
            '\tos_unfair_lock m_lock = OS_UNFAIR_LOCK_INIT;',
            '\tstd::shared_ptr<RgfxUploadPool> m_pool;\n'
            '\tbool m_delivering = false;\n'
            '\tos_unfair_lock m_lock = OS_UNFAIR_LOCK_INIT;',
        ),
    )
    patch_file(
        'RgfxUploads.mm',
        (
            'void RgfxUploadPool::giveBack(std::vector<RgfxUploadChunk> &chunks)\n'
            '{\n'
            '\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\tfor (RgfxUploadChunk &c : chunks) {\n'
            '\t\tc.written = 0;\n'
            '\t\tm_free.push_back(c);\n'
            '\t}\n'
            '\tchunks.clear();\n'
            '}',
            'void RgfxUploadPool::giveBack(std::vector<RgfxUploadChunk> &chunks, bool delivering)\n'
            '{\n'
            '\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\tif (delivering)\n'
            '\t\t++m_delivering;\n'
            '\tfor (RgfxUploadChunk &c : chunks) {\n'
            '\t\tc.written = 0;\n'
            '\t\tm_free.push_back(c);\n'
            '\t}\n'
            '\tchunks.clear();\n'
            '}\n'
            '\n'
            'void RgfxUploadPool::delivered()\n'
            '{\n'
            '\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\t--m_delivering;\n'
            '}\n'
            '\n'
            'bool RgfxUploadPool::reclaim()\n'
            '{\n'
            '\tstd::vector<RgfxUploadChunk> idle;\n'
            '\t{\n'
            '\t\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\t\tif (m_free.empty() || m_delivering != 0 ||\n'
            '\t\t    (m_serializer != nullptr && m_serializer->wouldDeferGiveBack()))\n'
            '\t\t\treturn false;\n'
            '\t\tidle.swap(m_free);\n'
            '\t}\n'
            '\treturn !idle.empty();\n'
            '}',
        ),
        (
            'RgfxBodyPool::~RgfxBodyPool()\n'
            '{\n'
            '\tif (m_region != nullptr) {\n'
            '\t\tfor (const RgfxBodyBlock &b : m_free) {\n'
            '\t\t\tm_region->release(b.offset);\n'
            '\t\t}\n'
            '\t}\n'
            '}',
            'RgfxBodyPool::~RgfxBodyPool()\n'
            '{\n'
            '\tif (m_region != nullptr)\n'
            '\t\treclaim();\n'
            '}\n'
            '\n'
            'bool RgfxBodyPool::reclaim()\n'
            '{\n'
            '\tstd::vector<RgfxBodyBlock> idle;\n'
            '\t{\n'
            '\t\tstd::lock_guard<std::mutex> hold(m_lock);\n'
            '\t\tidle.swap(m_free);\n'
            '\t}\n'
            '\tfor (const RgfxBodyBlock &b : idle)\n'
            '\t\tm_region->release(b.offset);\n'
            '\treturn !idle.empty();\n'
            '}',
        ),
        (
            'RgfxUploadArena::~RgfxUploadArena()\n'
            '{\n'
            '\tgiveBack();\n'
            '}',
            'RgfxUploadArena::~RgfxUploadArena()\n'
            '{\n'
            '\tdelivered();\n'
            '\tif (m_pool != nullptr && !m_chunks.empty())\n'
            '\t\tm_pool->giveBack(m_chunks);\n'
            '}',
        ),
        (
            '\tif (m_pool != nullptr && !chunks.empty()) {\n'
            '\t\tm_pool->giveBack(chunks);\n'
            '\t}\n'
            '}',
            '\tif (m_pool != nullptr && !chunks.empty()) {\n'
            '\t\tm_delivering = true;\n'
            '\t\tm_pool->giveBack(chunks, true);\n'
            '\t}\n'
            '}\n'
            '\n'
            'void RgfxUploadArena::delivered()\n'
            '{\n'
            '\tif (m_delivering) {\n'
            '\t\tm_delivering = false;\n'
            '\t\tm_pool->delivered();\n'
            '\t}\n'
            '}',
        ),
    )
    patch_file(
        'RgfxCommandObjects.mm',
        (
            '#include "RgfxSerializer.hpp"\n'
            '#include "reims_graphics_wire.h"',
            '#include "RgfxSerializer.hpp"\n'
            '#include "RgfxSlabs.hpp"\n'
            '#include "reims_graphics_wire.h"',
        ),
        (
            '\tif (_bodyPool == nullptr && region != nullptr)\n'
            '\t\t_bodyPool = std::make_shared<RgfxBodyPool>(region);',
            '\tif (_bodyPool == nullptr && region != nullptr) {\n'
            '\t\t_bodyPool = std::make_shared<RgfxBodyPool>(region);\n'
            '\t\tregion->addQueueCache(_bodyPool);\n'
            '\t}',
        ),
        (
            '\tif (_uploadPool == nullptr)\n'
            '\t\t_uploadPool = std::make_shared<RgfxUploadPool>(region, serializer, device, slabs, managed);',
            '\tif (_uploadPool == nullptr) {\n'
            '\t\t_uploadPool = std::make_shared<RgfxUploadPool>(region, serializer, device, slabs, managed);\n'
            '\t\tif (region != nullptr && (slabs == nullptr || slabs->inRegion()))\n'
            '\t\t\tregion->addQueueCache(_uploadPool);\n'
            '\t}',
        ),
        (
            '\tRgfxRingLaterArms arms;\n'
            '\t_kept.clear();\n'
            '\t[self rgfxLetResidencySetsGo];',
            '\tRgfxRingLaterArms arms;\n'
            '\t_kept.clear();\n'
            '\tif (_uploads != nullptr)\n'
            '\t\t_uploads->delivered();\n'
            '\t[self rgfxLetResidencySetsGo];',
        ),
    )
    applied.append('V28_REIMS_RECLAIM_QBUF')

print(f"Applied v28-reims ({', '.join(applied)}) to {root}")
