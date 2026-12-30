# SPDX-License-Identifier: GPL-3.0-or-later
"""Tabphone v31. Apply to a fresh post-v30 Carryseed staging tree."""
import os
import sys
from pathlib import Path

kernel = Path(sys.argv[1]) / 'kernel'


def enabled(name, default='1'):
    value = os.environ.get(name, default)
    if value not in ('0', '1'):
        raise ValueError(f'{name} must be 0 or 1')
    return value == '1'


def patch(name, *edits):
    path = kernel / name
    source = path.read_text()
    for old, new in edits:
        if source.count(old) != 1:
            raise ValueError(f'{name}: expected one v30 anchor for {old[:120]!r}')
        source = source.replace(old, new, 1)
    path.write_text(source)


if enabled('V31_WL_KNOTE_REREG'):
    # x86sim/iDroid@db069db9: distinguish a real NOTE_WL_SYNC_WAKE from anything else that
    # detaches or steals a SYNC_WAIT knote, and re-register while the workloop still exists.
    patch('kevent.cpp',
          ('  uint32_t wait_token;        // a SYNC_WAIT knote: its waiter\'s token (0 once the slot is reused)\n',
           '  uint32_t wait_token;        // a SYNC_WAIT knote: its waiter\'s token (0 once the slot is reused)\n'
           '  bool* wait_over;            // a SYNC_WAIT waiter\'s stack flag: set by SYNC_WAKE before detach/wake\n'),
          ('''void detach_knote(int i) {
  Knote& k = g_knotes[i];
  if (!k.used) return;
  timer_list_remove(i);
  uint16_t prev = k.kq_prev, next = k.kq_next;
  if (prev) g_knotes[prev - 1].kq_next = next;
  else g_kqs[k.kq].knote_head = next;
  if (next) g_knotes[next - 1].kq_prev = prev;
  k.kq_prev = 0;
  k.kq_next = 0;
  k.used = false;
  if (i < g_free_knote_hint) g_free_knote_hint = i;
}''',
           '''void detach_knote(int i) {
  Knote& k = g_knotes[i];
  if (!k.used) return;
  const bool had_waiter = k.wait_over != nullptr;
  k.wait_over = nullptr;
  timer_list_remove(i);
  uint16_t prev = k.kq_prev, next = k.kq_next;
  if (prev) g_knotes[prev - 1].kq_next = next;
  else g_kqs[k.kq].knote_head = next;
  if (next) g_knotes[next - 1].kq_prev = prev;
  k.kq_prev = 0;
  k.kq_next = 0;
  k.used = false;
  if (i < g_free_knote_hint) g_free_knote_hint = i;
  if (had_waiter && g_wl_waiters[i] > 0) {
    g_wl_seq[i].fetch_add(1, std::memory_order_release);
    queue_wake(&g_wl_seq[i], true);
  }
}'''),
          ('''  if (c.fflags & NOTE_WL_SYNC_WAKE) {
    if (c.flags & EV_DELETE) {  // wake and drop: the waiter sees its knote gone and returns
      if (i < 0) return d::ENOENT_;
      detach_knote(i);
      g_wl_seq[i].fetch_add(1, std::memory_order_release);
      if (g_wl_waiters[i] > 0) queue_wake(&g_wl_seq[i], true);
      return 0;
    }
    if (i < 0) {
      i = free_knote();
      if (i < 0) return d::ENOMEM_;
      g_knotes[i] = {};
      attach_knote(i, kq);
      g_knotes[i].kev = c;
    }
    if (!(c.fflags & NOTE_WL_DISCOVER_OWNER) || c.ext[1] == 0 || true) {
      g_knotes[i].wl_woken = true;
      g_wl_seq[i].fetch_add(1, std::memory_order_release);
      if (g_wl_waiters[i] > 0) queue_wake(&g_wl_seq[i], true);
    }
    return 0;
  }
  if (c.fflags & NOTE_WL_SYNC_WAIT) {
    if (i < 0) {
      i = free_knote();
      if (i < 0) return d::ENOMEM_;
      g_knotes[i] = {};
      attach_knote(i, kq);
      g_knotes[i].kev = c;
    }
    // The waker deletes the knote (EV_DELETE) and the slot may go to a new knote before
    // this thread runs again: the token tells this wait's knote from a later tenant.
    static uint32_t next_token = 0;
    uint32_t token = ++next_token ? next_token : ++next_token;
    g_knotes[i].wait_token = token;
    auto mine = [&] { return g_knotes[i].used && g_knotes[i].wait_token == token; };
    if (mine() && !g_knotes[i].wl_woken) {
      ++g_wl_waiters[i];
      while (mine() && !g_knotes[i].wl_woken) {
        uint32_t seq = g_wl_seq[i].load(std::memory_order_acquire);
        temp_unlock();
        futex_call(&g_wl_seq[i], FUTEX_WAIT_PRIVATE, static_cast<int>(seq));
        g_lock.lock();
      }
      --g_wl_waiters[i];
    }
    if (mine()) g_knotes[i].wl_woken = false;
    return 0;
  }''',
           '''  if (c.fflags & NOTE_WL_SYNC_WAKE) {
    if (c.flags & EV_DELETE) {  // wake and drop: the waiter sees its knote gone and returns
      if (i < 0) return d::ENOENT_;
      if (g_knotes[i].wait_over) *g_knotes[i].wait_over = true;
      g_knotes[i].wait_over = nullptr;
      detach_knote(i);
      g_wl_seq[i].fetch_add(1, std::memory_order_release);
      if (g_wl_waiters[i] > 0) queue_wake(&g_wl_seq[i], true);
      return 0;
    }
    if (i < 0) {
      i = free_knote();
      if (i < 0) return d::ENOMEM_;
      g_knotes[i] = {};
      attach_knote(i, kq);
      g_knotes[i].kev = c;
    }
    if (!(c.fflags & NOTE_WL_DISCOVER_OWNER) || c.ext[1] == 0 || true) {
      if (g_knotes[i].wait_over) *g_knotes[i].wait_over = true;
      g_knotes[i].wait_over = nullptr;
      g_knotes[i].wl_woken = true;
      g_wl_seq[i].fetch_add(1, std::memory_order_release);
      if (g_wl_waiters[i] > 0) queue_wake(&g_wl_seq[i], true);
    }
    return 0;
  }
  if (c.fflags & NOTE_WL_SYNC_WAIT) {
    // The waker deletes the knote (EV_DELETE) and the slot may go to a new knote before
    // this thread runs again: the token tells this wait's knote from a later tenant, and
    // `over` tells a real SYNC_WAKE from anything else that detached or stole the slot.
    static uint32_t next_token = 0;
    const uint32_t token = ++next_token ? next_token : ++next_token;
    const uint64_t id = q.wl_id;
    bool over = false;
    for (;;) {
      if (i < 0) {
        if (!q.used || q.wl_id != id) return 0;
        i = free_knote();
        if (i < 0) return d::ENOMEM_;
        g_knotes[i] = {};
        attach_knote(i, kq);
        g_knotes[i].kev = c;
      }
      if (g_knotes[i].wl_woken) {
        g_knotes[i].wl_woken = false;
        g_knotes[i].wait_over = nullptr;
        return 0;
      }
      const int slot = i;
      g_knotes[slot].wait_token = token;
      g_knotes[slot].wait_over = &over;
      auto mine = [&] { return g_knotes[slot].used && g_knotes[slot].wait_token == token; };
      ++g_wl_waiters[slot];
      while (!over && mine() && !g_knotes[slot].wl_woken) {
        uint32_t seq = g_wl_seq[slot].load(std::memory_order_acquire);
        temp_unlock();
        futex_call(&g_wl_seq[slot], FUTEX_WAIT_PRIVATE, static_cast<int>(seq));
        g_lock.lock();
      }
      --g_wl_waiters[slot];
      if (mine()) {
        g_knotes[slot].wl_woken = false;
        g_knotes[slot].wait_over = nullptr;
        return 0;
      }
      if (over) return 0;
      if (!q.used || q.wl_id != id) return 0;
      i = find(kq, c.ident, EVFILT_WORKLOOP, 0, false);
    }
  }'''))

if enabled('V31_VOUCHER_CANON'):
    # x86sim/iDroid@db069db9: canonicalize voucher ports per persona and implement
    # mach_voucher_extract_attr_recipe_trap.
    patch('ipc.h',
          ('uint32_t kobject_port(mig::Kobj kind, uint64_t data);\n',
           'uint32_t kobject_port(mig::Kobj kind, uint64_t data);\n'
           '// Canonical voucher port for `persona` (a send right in this task\'s space).\n'
           'uint32_t voucher_port(uint32_t persona);\n'))
    patch('ipc.cpp',
          ('  uint32_t owner_prev, owner_next;  // intrusive list on owner_task\'s owned_head\n',
           '  uint32_t owner_prev, owner_next;  // intrusive list on owner_task\'s owned_head\n'
           '  uint32_t io_next;                 // intrusive list of live canonical voucher ports\n'),
          ('  uint32_t host_port, host_priv_port, clock_port;\n',
           '  uint32_t host_port, host_priv_port, clock_port;\n'
           '  uint32_t vouchers;            // head of live kVoucher ports linked via Port::io_next\n'),
          ('''void free_port(uint32_t id) {
  Port& p = g->ports[id];
  if (!p.used) return;
  p.used = false;
  g->port_free_q[g->port_free_tail] = id;
  g->port_free_tail = (g->port_free_tail + 1) & (kMaxPorts - 1);
}''',
           '''void free_port(uint32_t id) {
  Port& p = g->ports[id];
  if (!p.used) return;
  if (p.kind == Kind::kKobj && p.kobj == mig::Kobj::kVoucher) {
    uint32_t* link = &g->vouchers;
    while (*link && *link != id) link = &g->ports[*link].io_next;
    if (*link == id) *link = p.io_next;
    p.io_next = 0;
  }
  p.used = false;
  g->port_free_q[g->port_free_tail] = id;
  g->port_free_tail = (g->port_free_tail + 1) & (kMaxPorts - 1);
}'''),
          ('''uint32_t kobject_port(mig::Kobj kind, uint64_t data) {
  IpcHold h;
  uint32_t id = alloc_port(Kind::kKobj);
  g->ports[id].kobj = kind;
  g->ports[id].kobj_data = data;
  g->ports[id].srights = 1;
  if (kind == mig::Kobj::kThread || kind == mig::Kobj::kSemaphore)
    owner_link(g_task, id);
  return insert(id, R_SEND);
}''',
           '''// Canonical voucher port for `persona` (g->lock held). Returns a port id with an
// added send right, or 0 if no port slot is available.
static uint32_t voucher_of(uint32_t persona) {
  for (uint32_t id = g->vouchers; id; id = g->ports[id].io_next) {
    Port& p = g->ports[id];
    if (p.used && p.alive && p.kobj == mig::Kobj::kVoucher && p.kobj_data == persona) {
      p.srights++;
      return id;
    }
  }
  if (g->port_hi >= kMaxPorts && g->port_free_head == g->port_free_tail) return 0;
  uint32_t id = alloc_port(Kind::kKobj);
  Port& p = g->ports[id];
  p.kobj = mig::Kobj::kVoucher;
  p.kobj_data = persona;
  p.srights = 1;
  p.io_next = g->vouchers;
  g->vouchers = id;
  return id;
}

uint32_t voucher_port(uint32_t persona) {
  IpcHold h;
  uint32_t id = voucher_of(persona);
  return id ? insert(id, R_SEND) : 0;
}

uint32_t kobject_port(mig::Kobj kind, uint64_t data) {
  IpcHold h;
  uint32_t id = alloc_port(Kind::kKobj);
  g->ports[id].kobj = kind;
  g->ports[id].kobj_data = data;
  g->ports[id].srights = 1;
  if (kind == mig::Kobj::kThread || kind == mig::Kobj::kSemaphore)
    owner_link(g_task, id);
  return insert(id, R_SEND);
}'''))
    patch('mach.cpp',
          ('      put<uint32_t>(a[3], have ? ipc::kobject_port(mig::Kobj::kVoucher, persona) : 0);\n'
           '      return KERN_SUCCESS;\n'
           '    }\n',
           '''      put<uint32_t>(a[3], have ? ipc::voucher_port(persona) : 0);
      return KERN_SUCCESS;
    }
    case M_mach_voucher_extract_attr_recipe_trap: {
      // mach_voucher_extract_attr_recipe_trap(voucher, key, recipe, recipe_size*)
      constexpr uint32_t kKeyBank = 3;
      constexpr uint64_t KERN_NO_SPACE = 3;
      constexpr uint64_t MIG_ARRAY_TOO_LARGE = static_cast<uint32_t>(-307);
      if (!a[3]) return KERN_INVALID_ARGUMENT;
      const uint32_t room = get<uint32_t>(a[3]);
      if (room > 5120) return MIG_ARRAY_TOO_LARGE;
      uint64_t data = 0;
      if (ipc::kobject_of(static_cast<uint32_t>(a[0]), &data) != mig::Kobj::kVoucher)
        return ipc::MACH_SEND_INVALID_DEST;
      const uint32_t key = static_cast<uint32_t>(a[1]);
      if (key != kKeyBank) {
        put<uint32_t>(a[3], 0);
        return KERN_SUCCESS;
      }
      const uint32_t recipe[4] = {key, 0, 0, 0};
      if (room < sizeof recipe) return KERN_NO_SPACE;
      if (!a[2]) return KERN_INVALID_ARGUMENT;
      memcpy(reinterpret_cast<void*>(a[2]), recipe, sizeof recipe);
      put<uint32_t>(a[3], static_cast<uint32_t>(sizeof recipe));
      return KERN_SUCCESS;
    }
'''))

if enabled('V31_CHRONOD_WIDGET_DEBUG'):
    # x86sim/iDroid@db069db9: report P_TRACED to chronod for .appex/ extensions that have
    # already spent >=10 s of CPU time so chronod's widget render watchdog does not kill them.
    patch('proc.h',
          ('bool info_of_pid(int32_t pid, Info* out);\n',
           'bool info_of_pid(int32_t pid, Info* out);\n'
           'bool shown_as_debugged(int32_t pid);\n'))
    patch('proc.cpp',
          ('#include <unistd.h>\n', '#include <time.h>\n#include <unistd.h>\n'),
          ('''bool info_of_pid(int32_t pid, Info* out) {
  shm::Hold h(g->lock);
  Proc* p = by_pid(pid);
  if (!p) return false;
  memcpy(out->comm, p->comm, sizeof out->comm);
  out->ppid = p->ppid;
  out->cred = p->cred;
  out->exited = p->exited;
  return true;
}''',
           '''bool info_of_pid(int32_t pid, Info* out) {
  shm::Hold h(g->lock);
  Proc* p = by_pid(pid);
  if (!p) return false;
  memcpy(out->comm, p->comm, sizeof out->comm);
  out->ppid = p->ppid;
  out->cred = p->cred;
  out->exited = p->exited;
  return true;
}

bool shown_as_debugged(int32_t pid) {
  if (!g || pid <= 0) return false;
  int32_t host = -1;
  {
    shm::Hold h(g->lock);
    if (!std::string_view(self().path).ends_with("/chronod")) return false;
    Proc* p = by_pid(pid);
    if (!p || p->exited || p->host_pid <= 0) return false;
    if (std::string_view(p->path).find(".appex/") == std::string_view::npos) return false;
    host = p->host_pid;
  }
  clockid_t clock;
  struct timespec used{};
  if (clock_getcpuclockid(host, &clock) != 0) return false;
  if (clock_gettime(clock, &used) != 0) return false;
  return used.tv_sec >= 10;
}'''))
    patch('bsd_proc.cpp',
          ('          uint32_t tail[7] = {0x10 /*LP64*/, cr.euid, cr.egid, cr.ruid, cr.rgid, cr.svuid, cr.svgid};\n',
           '          uint32_t tail[7] = {0x10 /*LP64*/ | (proc::shown_as_debugged(self) ? 0x2u /*P_TRACED*/ : 0u),\n'
           '                              cr.euid, cr.egid, cr.ruid, cr.rgid, cr.svuid, cr.svgid};\n'))
    patch('bsd_sysctl.cpp',
          ('    put(32, 0x4);                   // p_flag: P_LP64\n',
           '    put(32, 0x4u | (proc::shown_as_debugged(pid) ? 0x800u /*P_TRACED*/ : 0u));  // p_flag: P_LP64\n'))

if enabled('V31_IOKIT_BINPARSER_OFF'):
    # x86sim/iDroid@db069db9: index OSSerializeBinary objects by offset rather than deep-copying
    # every parsed Value into objs_.
    patch('iokit.cpp',
          ('''// OSSerializeBinary.
class BinParser {
 public:
  BinParser(const uint8_t* p, size_t n) : p_(p), n_(n) {}
  bool parse(Value* out) {
    if (n_ < 4 || (p_[0] != 0xd3 && p_[0] != 0xd4)) return false;
    pos_ = 4;
    bool end;
    return one(out, &end);
  }

 private:
  bool word(uint32_t* w) {
    if (pos_ + 4 > n_) return false;
    memcpy(w, p_ + pos_, 4);
    pos_ += 4;
    return true;
  }
  bool one(Value* v, bool* end) {
    uint32_t key;
    if (!word(&key)) return false;
    uint32_t type = key & 0x7F000000u, len = key & 0x00FFFFFFu;
    *end = key & 0x80000000u;
    size_t padded = (len + 3) & ~3u;
    size_t my_index = objs_.size();
    objs_.emplace_back();
    switch (type) {
      case 0x01000000: case 0x02000000: case 0x03000000: {
        v->t = type == 0x01000000 ? Value::kDict : type == 0x02000000 ? Value::kArray : Value::kSet;
        bool e = len == 0;
        while (!e) {
          if (v->t == Value::kDict) {
            Value k;
            bool ke;
            if (!one(&k, &ke)) return false;
            Value val;
            if (!one(&val, &e)) return false;
            std::string ks = k.s;
            if (k.t == Value::kString && !ks.empty() && ks.back() == 0) ks.pop_back();
            v->dict.emplace_back(ks, std::move(val));
          } else {
            Value val;
            if (!one(&val, &e)) return false;
            v->arr.push_back(std::move(val));
          }
        }
        break;
      }
      case 0x04000000:  // number: len = bits, 8 bytes follow
        if (pos_ + 8 > n_) return false;
        v->t = Value::kNumber;
        v->bits = len;
        memcpy(&v->num, p_ + pos_, 8);
        pos_ += 8;
        break;
      case 0x08000000:  // symbol (length includes the NUL)
        if (pos_ + padded > n_) return false;
        v->t = Value::kString;
        v->s.assign(reinterpret_cast<const char*>(p_ + pos_), len ? len - 1 : 0);
        pos_ += padded;
        break;
      case 0x09000000:  // string
      case 0x0A000000:  // data
        if (pos_ + padded > n_) return false;
        v->t = type == 0x09000000 ? Value::kString : Value::kData;
        v->s.assign(reinterpret_cast<const char*>(p_ + pos_), len);
        pos_ += padded;
        break;
      case 0x0B000000:
        v->t = Value::kBool;
        v->b = len != 0;
        break;
      case 0x0C000000:  // reference to an earlier object
        if (len >= my_index) return false;
        *v = objs_[len];
        objs_.pop_back();
        return true;
      default:
        return false;
    }
    objs_[my_index] = *v;
    return true;
  }
  const uint8_t* p_;
  size_t n_, pos_ = 0;
  std::vector<Value> objs_;
};''',
           '''// OSSerializeBinary.
class BinParser {
 public:
  BinParser(const uint8_t* p, size_t n) : p_(p), n_(n) {}
  bool parse(Value* out) {
    if (n_ < 4 || (p_[0] != 0xd3 && p_[0] != 0xd4)) return false;
    pos_ = 4;
    bool end;
    return one(out, &end, 0);
  }

 private:
  struct Object {
    size_t at;
    bool complete = false;
  };
  static constexpr int kMaxDepth = 128;
  bool word(uint32_t* w) {
    if (pos_ + 4 > n_) return false;
    memcpy(w, p_ + pos_, 4);
    pos_ += 4;
    return true;
  }
  bool read_again(size_t at, Value* v, int depth) {
    if (depth > kMaxDepth) return false;
    const size_t saved_pos = pos_;
    const bool saved_again = again_;
    pos_ = at;
    again_ = true;
    bool ignored_end = false;
    const bool ok = one(v, &ignored_end, depth);
    pos_ = saved_pos;
    again_ = saved_again;
    return ok;
  }
  bool one(Value* v, bool* end, int depth) {
    if (depth > kMaxDepth) return false;
    const size_t at = pos_;
    uint32_t key;
    if (!word(&key)) return false;
    uint32_t type = key & 0x7F000000u, len = key & 0x00FFFFFFu;
    *end = (key & 0x80000000u) != 0;
    if (type == 0x0C000000) {  // reference to an earlier object
      if (len >= objs_.size() || !objs_[len].complete) return false;
      return read_again(objs_[len].at, v, depth + 1);
    }
    size_t padded = (len + 3) & ~3u;
    size_t my_index = 0;
    if (!again_) {
      my_index = objs_.size();
      objs_.push_back(Object{at, false});
    }
    switch (type) {
      case 0x01000000: case 0x02000000: case 0x03000000: {
        v->t = type == 0x01000000 ? Value::kDict : type == 0x02000000 ? Value::kArray : Value::kSet;
        bool e = len == 0;
        while (!e) {
          if (v->t == Value::kDict) {
            Value k;
            bool ke;
            if (!one(&k, &ke, depth + 1)) return false;
            Value val;
            if (!one(&val, &e, depth + 1)) return false;
            std::string ks = k.s;
            if (k.t == Value::kString && !ks.empty() && ks.back() == 0) ks.pop_back();
            v->dict.emplace_back(ks, std::move(val));
          } else {
            Value val;
            if (!one(&val, &e, depth + 1)) return false;
            v->arr.push_back(std::move(val));
          }
        }
        break;
      }
      case 0x04000000:  // number: len = bits, 8 bytes follow
        if (pos_ + 8 > n_) return false;
        v->t = Value::kNumber;
        v->bits = len;
        memcpy(&v->num, p_ + pos_, 8);
        pos_ += 8;
        break;
      case 0x08000000:  // symbol (length includes the NUL)
        if (padded > n_ - pos_) return false;
        v->t = Value::kString;
        v->s.assign(reinterpret_cast<const char*>(p_ + pos_), len ? len - 1 : 0);
        pos_ += padded;
        break;
      case 0x09000000:  // string
      case 0x0A000000:  // data
        if (padded > n_ - pos_) return false;
        v->t = type == 0x09000000 ? Value::kString : Value::kData;
        v->s.assign(reinterpret_cast<const char*>(p_ + pos_), len);
        pos_ += padded;
        break;
      case 0x0B000000:
        v->t = Value::kBool;
        v->b = len != 0;
        break;
      default:
        return false;
    }
    if (!again_) objs_[my_index].complete = true;
    return true;
  }
  const uint8_t* p_;
  size_t n_, pos_ = 0;
  std::vector<Object> objs_;
  bool again_ = false;
};'''))

if enabled('V31_GPU_LOCK_AUDIT'):
    # Lock audit fixes in gpu.cpp:
    # 1. Never hold g_lock across dial() or kOpen/kAttach socket exchange() in take_connection().
    #    Serialize concurrent first-open callers via g_opening/g_open_cv and run kAttach fully lock-free.
    # 2. Protect g_pending_batch / g_batch_inflight teardown in end_client() with g_batch_lock +
    #    notify_all(), and read g_client atomically in host_method() (g_lock -> g_batch_lock order).
    patch('gpu.cpp',
          ('uint64_t g_client = 0, g_key = 0;\n',
           'std::atomic<uint64_t> g_client{0};\n'
           'uint64_t g_key = 0;\n'
           'std::condition_variable g_open_cv;\n'
           'bool g_opening = false;\n'),
          ('''// A connection of this process's client for one call, the client opened at the first.
int take_connection(uint32_t* generation) {
  std::lock_guard<std::mutex> hold(g_lock);
  *generation = g_generation;
  if (!g_idle.empty()) {
    int fd = g_idle.back();
    g_idle.pop_back();
    g_busy.push_back(fd);
    return fd;
  }
  int fd = dial();
  if (fd < 0) {
    logf("ikernel: host pid %d: the GPU's host at %s is gone (errno %d)", getpid(), g_host.c_str(), errno);
    return -1;
  }
  gpulink::Request rq{};
  rq.magic = gpulink::kMagic;
  rq.op = g_client ? gpulink::kAttach : gpulink::kOpen;
  rq.client = g_client;
  rq.key = g_key;
  gpulink::Reply rp{};
  std::vector<uint8_t> bytes;
  int region = -1;
  if (!exchange(fd, rq, nullptr, rp, bytes, &region) || rp.result != 0 || (!g_client && !tcp() && region < 0)) {
    if (region >= 0) ::close(region);
    ::close(fd);
    return -1;
  }
  if (!g_client) {
    g_client = rp.client;
    g_key = rp.key;
    g_region_fd = region;
  } else if (region >= 0) {
    ::close(region);
  }
  g_busy.push_back(fd);
  return fd;
}''',
           '''// A connection of this process's client for one call, the client opened at the first.
// Never holds g_lock across dial() or exchange() so concurrent submits, completions,
// give_connection(), and close() never stall behind a slow connect or attach RPC.
int take_connection(uint32_t* generation) {
  uint64_t client = 0, key = 0;
  uint32_t gen = 0;
  bool opening = false;
  {
    std::unique_lock<std::mutex> hold(g_lock);
    for (;;) {
      gen = g_generation;
      if (!g_idle.empty()) {
        int fd = g_idle.back();
        g_idle.pop_back();
        g_busy.push_back(fd);
        *generation = gen;
        return fd;
      }
      client = g_client.load(std::memory_order_relaxed);
      if (client != 0) {
        key = g_key;
        break;
      }
      if (!g_opening) {
        g_opening = true;
        opening = true;
        break;
      }
      g_open_cv.wait(hold);
    }
  }
  auto finish_opening = [&] {
    if (!opening) return;
    g_opening = false;
    g_open_cv.notify_all();
  };
  int fd = dial();
  if (fd < 0) {
    const int e = errno;
    if (opening) {
      std::lock_guard<std::mutex> hold(g_lock);
      finish_opening();
    }
    logf("ikernel: host pid %d: the GPU's host at %s is gone (errno %d)", getpid(), g_host.c_str(), e);
    return -1;
  }
  gpulink::Request rq{};
  rq.magic = gpulink::kMagic;
  rq.op = client ? gpulink::kAttach : gpulink::kOpen;
  rq.client = client;
  rq.key = key;
  gpulink::Reply rp{};
  std::vector<uint8_t> bytes;
  int region = -1;
  const bool ok = exchange(fd, rq, nullptr, rp, bytes, &region) && rp.result == 0 &&
                  (client != 0 || tcp() || region >= 0);
  if (!ok) {
    if (region >= 0) ::close(region);
    ::close(fd);
    if (opening) {
      std::lock_guard<std::mutex> hold(g_lock);
      finish_opening();
    }
    return -1;
  }
  std::lock_guard<std::mutex> hold(g_lock);
  if (gen != g_generation) {
    finish_opening();
    if (region >= 0) ::close(region);
    ::close(fd);
    return -1;
  }
  if (g_client.load(std::memory_order_relaxed) == 0) {
    g_key = rp.key;
    g_region_fd = region;
    g_client.store(rp.client, std::memory_order_release);
  } else if (region >= 0) {
    ::close(region);
  }
  finish_opening();
  g_busy.push_back(fd);
  *generation = gen;
  return fd;
}'''),
          ('''void end_client() {
  g_pending_batch.clear();
  g_batch_inflight = 0;
  for (int fd : g_idle) ::close(fd);
  g_idle.clear();
  // A call in flight holds its connection, and closes it as it returns.
  for (int fd : g_busy) shutdown(fd, SHUT_RDWR);
  if (g_region_fd >= 0) ::close(g_region_fd);
  g_region_fd = -1;
  g_client = g_key = 0;
  g_wakes_queues.clear();
  g_blocks.clear();
  g_generation++;
}''',
           '''void end_client() {
  {
    std::lock_guard<std::mutex> bhold(g_batch_lock);
    g_pending_batch.clear();
    g_batch_inflight = 0;
    g_batch_cv.notify_all();
  }
  for (int fd : g_idle) ::close(fd);
  g_idle.clear();
  // A call in flight holds its connection, and closes it as it returns.
  for (int fd : g_busy) shutdown(fd, SHUT_RDWR);
  if (g_region_fd >= 0) ::close(g_region_fd);
  g_region_fd = -1;
  g_client.store(0, std::memory_order_release);
  g_key = 0;
  g_wakes_queues.clear();
  g_blocks.clear();
  g_generation++;
  g_open_cv.notify_all();
}'''),
          ('                               can_coalesce_ctrl_v15(struct_in, g_client);\n',
           '                               can_coalesce_ctrl_v15(struct_in, g_client.load(std::memory_order_acquire));\n'),
          ('  new (&g_lock) std::mutex();\n',
           '  new (&g_lock) std::mutex();\n'
           '  new (&g_open_cv) std::condition_variable();\n'
           '  g_opening = false;\n'),
          ('    g_client = g_key = 0;\n',
           '    g_client.store(0, std::memory_order_relaxed);\n'
           '    g_key = 0;\n'))

if enabled('V31_LEAN_SERVICES'):
    # Runtime virtual overlay for PID 1's read of disabled.plist (zero image mutation).
    patch('proc.h',
          ('extern const char* g_panel_env;\n',
           'extern const char* g_panel_env;\n'
           '// --lean / --lean=minimal / TABPHONE_LEAN=1|2 (0=off, 1=Tier 1, 2=Tier 1+2).\n'
           'extern int g_lean_mode;\n'))
    patch('proc.cpp',
          ('const char* g_panel_env = nullptr;\n',
           'const char* g_panel_env = nullptr;\n'
           'int g_lean_mode = 0;\n'))
    patch('main.cpp',
          ('  int first_pid = -1;\n',
           '  int first_pid = -1;\n'
           '  int lean_cli = -1;\n'),
          ('    else if (!strcmp(argv[i], "--only") && i + 1 < argc) snprintf(g_log_only, sizeof g_log_only, "%s", argv[++i]);\n',
           '    else if (!strcmp(argv[i], "--lean") || !strcmp(argv[i], "--lean=1")) lean_cli = 1;\n'
           '    else if (!strcmp(argv[i], "--lean=minimal") || !strcmp(argv[i], "--lean=2")) lean_cli = 2;\n'
           '    else if (!strcmp(argv[i], "--lean=off") || !strcmp(argv[i], "--lean=0")) lean_cli = 0;\n'
           '    else if (!strcmp(argv[i], "--only") && i + 1 < argc) snprintf(g_log_only, sizeof g_log_only, "%s", argv[++i]);\n'),
          ('  envs[nenv] = nullptr;\n',
           '''  if (lean_cli >= 0) {
    proc::g_lean_mode = lean_cli;
  } else if (const char* env_lean = getenv("TABPHONE_LEAN")) {
    if (!strcmp(env_lean, "2") || !strcmp(env_lean, "minimal")) proc::g_lean_mode = 2;
    else if (!strcmp(env_lean, "1")) proc::g_lean_mode = 1;
    else proc::g_lean_mode = 0;
  }
  envs[nenv] = nullptr;
'''))
    patch('bsd.cpp',
          ('#include <cstdio>\n#include <cstring>\n',
           '#include <cstdio>\n#include <cstdlib>\n#include <cstring>\n#include <string>\n'),
          ('''// Resolves (dirfd, path) to a host path.
int at_path(int64_t dirfd, uint64_t p, bool follow, char* host_out) {
  const char* gpth = gstr(p);
  if (!gpth) return d::EFAULT_;
  if (gpth[0] == '/' || static_cast<int32_t>(dirfd) == d::AT_FDCWD_)
    return path::resolve(gpth, follow, host_out);
  char base[path::kMax];
  if (!fd_guest_path(static_cast<int>(dirfd), base)) return d::EBADF_;
  return path::resolve(gpth, follow, host_out, nullptr, base);
}''',
           '''// Resolves (dirfd, path) to a host path (and optionally the resolved guest path).
int at_path(int64_t dirfd, uint64_t p, bool follow, char* host_out, char* guest_out = nullptr) {
  const char* gpth = gstr(p);
  if (!gpth) return d::EFAULT_;
  if (gpth[0] == '/' || static_cast<int32_t>(dirfd) == d::AT_FDCWD_)
    return path::resolve(gpth, follow, host_out, guest_out);
  char base[path::kMax];
  if (!fd_guest_path(static_cast<int>(dirfd), base)) return d::EBADF_;
  return path::resolve(gpth, follow, host_out, guest_out, base);
}

// Runtime virtual overlay for launchd's read of disabled.plist under --lean / --lean=minimal.
// Keeps rootfs.img / data.img completely untouched on disk.
int open_lean_disabled_plist(const char* host_path, int lflags) {
  static constexpr const char* kLeanTier1[] = {
      // Sharing/AirDrop/Nearby
      "com.apple.sharingd",
      "com.apple.devicesharingd",
      "com.apple.companiond",
      "com.apple.tvremoted",
      "com.apple.avatarsd",
      "com.apple.stickersd",
      "com.apple.icloud.fmflocatord",
      "com.apple.rapportd",
      "com.apple.findmydeviced",
      "com.apple.airplayxpchelper",
      // Telemetry/Update/Analytics/ClassKit
      "com.apple.softwareupdateservicesd",
      "com.apple.ap.promotedcontentd",
      "com.apple.diagnosticextensionsd",
      "com.apple.feedbackd",
      "com.apple.securityuploadd",
      "com.apple.osanalytics.osanalyticshelper",
      "com.apple.analyticsd",
      "com.apple.symptomsd",
      "com.apple.CrashReporterSupportHelper",
      "com.apple.progressd",
      // Siri/Voice/Intelligence
      "com.apple.assistantd",
      "com.apple.assistant_cdmd",
      "com.apple.assistant_service",
      "com.apple.siriactionsd",
      "com.apple.siriinferenced",
      "com.apple.siriknowledged",
      "com.apple.sirittsd",
      "com.apple.corespeechd",
      "com.apple.voiced",
      "com.apple.voicebankingd",
      "com.apple.speechmodeltrainingd",
      "com.apple.intelligenceplatformd",
      "com.apple.intelligencecontextd",
      "com.apple.intelligenceflowd",
      "com.apple.generativeexperiencesd",
      "com.apple.modelmanagerd",
      // Proactive/BG Scheduler
      "com.apple.duetexpertd",
      "com.apple.dasd",
      // Wallet/Store/iCloud/Photos-Analysis/Health/HomeKit/GameCenter/MDM/Mail-Sync/News/Spotlight-Index
      "com.apple.passd",
      "com.apple.financed",
      "com.apple.merchantd",
      "com.apple.coreidvd",
      "com.apple.appstored",
      "com.apple.appstorecomponentsd",
      "com.apple.itunescloudd",
      "com.apple.itunesstored",
      "com.apple.appleaccounttransparencyd",
      "com.apple.amsaccountsd",
      "com.apple.amsondevicestoraged",
      "com.apple.cloudphotod",
      "com.apple.photoanalysisd",
      "com.apple.photosface",
      "com.apple.mediaanalysisd.service",
      "com.apple.mediastream.mstreamd",
      "com.apple.healthappd",
      "com.apple.healthcontentd",
      "com.apple.healtheventsd",
      "com.apple.healthrecordsd",
      "com.apple.homeeventsd",
      "com.apple.gamesaved",
      "com.apple.managedappdistributiond",
      "com.apple.remotemanagementd",
      "com.apple.RemoteManagementAgent",
      "com.apple.managedassetsd",
      "com.apple.managedconfiguration.passcodenagd",
      "com.apple.email.maild",
      "com.apple.exchangesyncd",
      "com.apple.dataaccess.dataaccessd",
      "com.apple.newsd",
      "com.apple.weatherd",
      "com.apple.jetpackassetd",
      "com.apple.tipsd",
      "com.apple.asktod",
      "com.apple.imautomatichistorydeletionagent",
      "com.apple.facetimemessagestored",
      "com.apple.searchd",
      "com.apple.searchtoold",
      "com.apple.corespotlightservice",
  };
  static constexpr const char* kLeanTier2[] = {
      "com.apple.linkd",
      "com.apple.liveactivitiesd",
      "com.apple.chronod",
  };
  const int mode = proc::g_lean_mode;
  static std::string cached_src, cached_dst;
  static int cached_mode = -1;
  static struct stat cached_st{};
  struct stat src_st{};
  if (stat(host_path, &src_st) != 0 || !S_ISREG(src_st.st_mode)) return -1;
  if (cached_mode == mode && cached_src == host_path && !cached_dst.empty() &&
      cached_st.st_ino == src_st.st_ino && cached_st.st_size == src_st.st_size &&
      cached_st.st_mtim.tv_sec == src_st.st_mtim.tv_sec &&
      cached_st.st_mtim.tv_nsec == src_st.st_mtim.tv_nsec) {
    int fd = open(cached_dst.c_str(), lflags);
    if (fd >= 0) return fd;
  }

  int src = open(host_path, O_RDONLY | O_CLOEXEC | (lflags & O_NOFOLLOW));
  if (src < 0) return -1;
  std::string xml;
  char buf[4096];
  constexpr size_t kMaxXml = 4u << 20;
  for (;;) {
    ssize_t n = read(src, buf, sizeof buf);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) {
      close(src);
      return -1;
    }
    if (n == 0) break;
    if (xml.size() + static_cast<size_t>(n) > kMaxXml) {
      close(src);
      return -1;
    }
    xml.append(buf, static_cast<size_t>(n));
  }
  close(src);

  size_t close_pos = xml.rfind("</dict>");
  size_t empty_pos = std::string::npos;
  size_t empty_len = 0;
  if (close_pos == std::string::npos) {
    empty_pos = xml.rfind("<dict/>");
    if (empty_pos != std::string::npos) empty_len = 7;
    else {
      empty_pos = xml.rfind("<dict />");
      if (empty_pos != std::string::npos) empty_len = 8;
    }
    if (empty_pos == std::string::npos) return -1;
  }

  std::string add;
  size_t added_count = 0;
  auto append_list = [&](const char* const* list, size_t count) {
    for (size_t i = 0; i < count; ++i) {
      std::string key = "<key>";
      key += list[i];
      key += "</key>";
      if (xml.find(key) != std::string::npos) continue;
      add += "\\t";
      add += key;
      add += "\\n\\t<true/>\\n";
      ++added_count;
    }
  };
  append_list(kLeanTier1, sizeof kLeanTier1 / sizeof kLeanTier1[0]);
  if (mode >= 2)
    append_list(kLeanTier2, sizeof kLeanTier2 / sizeof kLeanTier2[0]);

  std::string merged;
  if (close_pos != std::string::npos) {
    merged.reserve(xml.size() + add.size());
    merged.append(xml, 0, close_pos);
    merged.append(add);
    merged.append(xml, close_pos, std::string::npos);
  } else {
    merged.reserve(xml.size() + add.size() + 16);
    merged.append(xml, 0, empty_pos);
    merged.append("<dict>\\n");
    merged.append(add);
    merged.append("</dict>");
    merged.append(xml, empty_pos + empty_len, std::string::npos);
  }

  // launchd checks fstat(fd).st_mode and rejects group/world-writable disabled.plist
  // (memfd_create defaults to 0777, which caused launchd to fall back to an empty list!).
  // Write a real 0644 file in ephemeral /tmp (RAM tmpfs, never touching /data/root) so
  // both stat() and open() see identical 0644 metadata and exact merged size.
  char dst[128], tmp[128];
  snprintf(dst, sizeof dst, "/tmp/.tp-disabled-lean-%d.plist", getpid());
  snprintf(tmp, sizeof tmp, "/tmp/.tp-disabled-lean-%d.tmp", getpid());
  int wfd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
  if (wfd >= 0) {
    (void)fchmod(wfd, 0644);
    size_t written = 0;
    bool ok = true;
    while (written < merged.size()) {
      ssize_t w = write(wfd, merged.data() + written, merged.size() - written);
      if (w < 0 && errno == EINTR) continue;
      if (w <= 0) { ok = false; break; }
      written += static_cast<size_t>(w);
    }
    close(wfd);
    if (ok && rename(tmp, dst) == 0) {
      cached_src = host_path;
      cached_dst = dst;
      cached_mode = mode;
      cached_st = src_st;
      logf("ikernel: lean mode %d disabled.plist ready (+%zu services, %zu -> %zu bytes, mode 0644)",
           mode, added_count, xml.size(), merged.size());
      int fd = open(dst, lflags);
      if (fd >= 0) return fd;
    } else {
      unlink(tmp);
    }
  }
  const bool cloexec = (lflags & O_CLOEXEC) != 0;
  int mfd = static_cast<int>(syscall(SYS_memfd_create, "tp-disabled", cloexec ? 1u : 0u));
  if (mfd < 0) return -1;
  (void)fchmod(mfd, 0644);
  size_t written = 0;
  while (written < merged.size()) {
    ssize_t w = write(mfd, merged.data() + written, merged.size() - written);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) { close(mfd); return -1; }
    written += static_cast<size_t>(w);
  }
  if (lseek(mfd, 0, SEEK_SET) != 0) { close(mfd); return -1; }
  return mfd;
}

const char* lean_disabled_stat_path(const char* host_path) {
  int fd = open_lean_disabled_plist(host_path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return nullptr;
  close(fd);
  static char dst[128];
  snprintf(dst, sizeof dst, "/tmp/.tp-disabled-lean-%d.plist", getpid());
  struct stat st{};
  return stat(dst, &st) == 0 ? dst : nullptr;
}'''),
          ('''Sys do_open(int64_t dirfd, uint64_t p, int dflags, int mode) {
  const char* gpth = gstr(p);
  if (!gpth) return Sys::fail(d::EFAULT_);
  char host_path[path::kMax];
  bool follow = !(dflags & (d::O_NOFOLLOW_ | d::O_SYMLINK_));
  if (int e = at_path(dirfd, p, follow, host_path)) return Sys::fail(e);''',
           '''Sys do_open(int64_t dirfd, uint64_t p, int dflags, int mode) {
  const char* gpth = gstr(p);
  if (!gpth) return Sys::fail(d::EFAULT_);
  char host_path[path::kMax];
  char guest_path[path::kMax];
  bool follow = !(dflags & (d::O_NOFOLLOW_ | d::O_SYMLINK_));
  if (int e = at_path(dirfd, p, follow, host_path, guest_path)) return Sys::fail(e);'''),
          ('  int fd = open(host_path, lflags, narrow ? (want | 0600) : want);\n',
           '''  if (proc::g_lean_mode > 0 && proc::self_pid() == 1 &&
      !(lflags & (O_CREAT | O_TRUNC | O_DIRECTORY)) &&
      (!strcmp(guest_path, "/private/var/db/com.apple.xpc.launchd/disabled.plist") ||
       !strcmp(guest_path, "/var/db/com.apple.xpc.launchd/disabled.plist"))) {
    int mfd = open_lean_disabled_plist(host_path, lflags);
    if (mfd >= 0) return host(mfd);
  }
  int fd = open(host_path, lflags, narrow ? (want | 0600) : want);
'''),
          ('''      char hp[path::kMax];
      bool follow = n == B_stat64 || n == B_stat64_extended;
      if (int e = path::resolve(gstr(a[0]), follow, hp)) return Sys::fail(e);
      Sys r = do_stat(hp, follow, a[1]);''',
           '''      char hp[path::kMax], gpath[path::kMax];
      bool follow = n == B_stat64 || n == B_stat64_extended;
      if (int e = path::resolve(gstr(a[0]), follow, hp, gpath)) return Sys::fail(e);
      if (proc::g_lean_mode > 0 && proc::self_pid() == 1 &&
          (!strcmp(gpath, "/private/var/db/com.apple.xpc.launchd/disabled.plist") ||
           !strcmp(gpath, "/var/db/com.apple.xpc.launchd/disabled.plist"))) {
        if (const char* lp = lean_disabled_stat_path(hp)) snprintf(hp, sizeof hp, "%s", lp);
      }
      Sys r = do_stat(hp, follow, a[1]);'''),
          ('''    case B_fstatat64: {
      char hp[path::kMax];
      bool follow = !(a[3] & d::AT_SYMLINK_NOFOLLOW_);
      if (int e = at_path(static_cast<int64_t>(a[0]), a[1], follow, hp)) return Sys::fail(e);
      return do_stat(hp, follow, a[2]);''',
           '''    case B_fstatat64: {
      char hp[path::kMax], gpath[path::kMax];
      bool follow = !(a[3] & d::AT_SYMLINK_NOFOLLOW_);
      if (int e = at_path(static_cast<int64_t>(a[0]), a[1], follow, hp, gpath)) return Sys::fail(e);
      if (proc::g_lean_mode > 0 && proc::self_pid() == 1 &&
          (!strcmp(gpath, "/private/var/db/com.apple.xpc.launchd/disabled.plist") ||
           !strcmp(gpath, "/var/db/com.apple.xpc.launchd/disabled.plist"))) {
        if (const char* lp = lean_disabled_stat_path(hp)) snprintf(hp, sizeof hp, "%s", lp);
      }
      return do_stat(hp, follow, a[2]);'''))

if enabled('V31_JETSAM'):
    # Lightweight in-kernel Jetsam idle reclamation (--jetsam / TABPHONE_JETSAM=1).
    patch('proc.h',
          ('bool is_protected_daemon(const char* path);\n',
           'bool is_protected_daemon(const char* path);\n'
           '// --jetsam / TABPHONE_JETSAM=1: periodic idle-extension & clean-daemon reclamation.\n'
           'extern bool g_jetsam_enabled;\n'
           'void set_jetsam_band(int32_t pid, int32_t band);\n'
           'void dirty_control(int32_t pid, uint32_t flavor, uint32_t arg, uint32_t* out_flags = nullptr);\n'))
    patch('proc.cpp',
          ('int g_nguest_env = 0;\n',
           'int g_nguest_env = 0;\n'
           'bool g_jetsam_enabled = false;\n'),
          ('  uint64_t udp_rx_bytes, udp_tx_bytes, udp_rx_packets, udp_tx_packets;\n};\n',
           '  uint64_t udp_rx_bytes, udp_tx_bytes, udp_rx_packets, udp_tx_packets;\n'
           '  int32_t jetsam_band;\n'
           '  uint32_t dirty_flags;           // 1=tracked, 2=allows_idle_exit, 4=dirty\n'
           '  int64_t suspended_since_ns;\n'
           '  int64_t clean_since_ns;\n'
           '};\n'),
          ('      "syslogd",              "bluetoothd",          "wifid",            "WirelessRadioManager",\n',
           '      "syslogd",              "bluetoothd",          "wifid",            "WirelessRadioManager",\n'
           '      "PosterBoard",          "posterboard",         "InputUI",          "WidgetRenderer_Activities",\n'
           '      "MercuryPoster",        "CollectionsPoster",   "chronod",\n'),
          ('''namespace {

void shed_under_pressure() {
  static std::atomic<int64_t> last_ns{0};
  const int64_t now = std::chrono::duration_cast<std::chrono::nanoseconds>(
                          std::chrono::steady_clock::now().time_since_epoch())
                          .count();''',
           '''namespace {

int64_t steady_now_ns() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

bool is_jetsam_protected_path(const char* path) {
  if (!path || !*path) return true;
  if (is_protected_daemon(path)) return true;
  const std::string_view gp(path);
  return gp.find("PosterBoard") != std::string_view::npos ||
         gp.find("MercuryPoster") != std::string_view::npos ||
         gp.find("CollectionsPoster") != std::string_view::npos ||
         gp.find("WidgetRenderer_Activities") != std::string_view::npos ||
         gp.find("WidgetRenderer") != std::string_view::npos ||
         gp.find("InputUI") != std::string_view::npos ||
         gp.find("chronod") != std::string_view::npos;
}

struct JetsamBackoffEntry {
  uint64_t hash;
  int64_t last_kill_ns;
  int64_t cooldown_ns;
  uint32_t rapid_respawns;
  bool skipped;
};
constexpr int kJetsamBackoffCap = 512;
JetsamBackoffEntry g_jetsam_backoff[kJetsamBackoffCap];

int jetsam_reclaim_idle(int64_t now, long pct, long avail_kb, long total_kb,
                        int (*killer)(pid_t, int) = ::kill) {
  constexpr int64_t kExtIdleNs = 30000000000LL;        // 30 s suspended .appex/
  constexpr int64_t kDaemonCleanNs = 60000000000LL;    // 60 s clean idle-exit daemon
  constexpr int64_t kBaseCooldownNs = 60000000000LL;   // 60 s -> 120 s -> 240 s
  constexpr int64_t kMaxCooldownNs = 240000000000LL;
  constexpr int64_t kRapidWindowNs = 120000000000LL;   // respawned shortly after cooldown

  struct Candidate {
    int32_t pid;
    int32_t host;
    int32_t band;
    int kind;  // 0 = suspended .appex/, 1 = clean idle-exit daemon
    char path[256];
  };
  static thread_local Candidate cands[kMaxProcs];
  int n = 0;
  {
    shm::Hold h(g->lock);
    for (auto& p : g->procs) {
      if (!p.used || p.exited || p.host_pid <= 0 || p.pid == 1) continue;
      if (is_jetsam_protected_path(p.path)) continue;
      const std::string_view gp(p.path);
      int kind = -1;
      if (gp.find(".appex/") != std::string_view::npos) {
        if (p.suspend_count > 0 && p.suspended_since_ns > 0 &&
            now - p.suspended_since_ns >= kExtIdleNs)
          kind = 0;
      } else if (gp.find(".app/") == std::string_view::npos) {
        if ((p.dirty_flags & (1u | 2u | 4u)) == (1u | 2u) &&
            p.clean_since_ns > 0 && now - p.clean_since_ns >= kDaemonCleanNs)
          kind = 1;
      }
      if (kind < 0) continue;
      cands[n].pid = p.pid;
      cands[n].host = p.host_pid;
      cands[n].band = p.jetsam_band;
      cands[n].kind = kind;
      snprintf(cands[n].path, sizeof cands[n].path, "%s", p.path);
      ++n;
    }
  }
  const int budget = pct < 40 ? 8 : 4;
  int killed = 0;
  for (int kind = 0; kind <= 1 && killed < budget; ++kind) {
    for (int i = 0; i < n && killed < budget; ++i) {
      if (cands[i].kind != kind) continue;
      uint64_t vh = 1469598103934665603ull;
      for (const char* s = cands[i].path; *s; ++s) {
        vh ^= static_cast<uint8_t>(*s);
        vh *= 1099511628211ull;
      }
      if (vh == 0) vh = 1;
      int match = -1, free_slot = -1;
      for (int j = 0; j < kJetsamBackoffCap; ++j) {
        if (g_jetsam_backoff[j].hash == vh) {
          match = j;
          break;
        }
        if (free_slot < 0 &&
            (g_jetsam_backoff[j].hash == 0 ||
             (!g_jetsam_backoff[j].skipped &&
              now - g_jetsam_backoff[j].last_kill_ns >=
                  g_jetsam_backoff[j].cooldown_ns + kRapidWindowNs))) {
          free_slot = j;
        }
      }
      bool rapid = false;
      if (match >= 0) {
        JetsamBackoffEntry& e = g_jetsam_backoff[match];
        if (e.skipped) continue;
        const int64_t elapsed = now - e.last_kill_ns;
        if (elapsed < e.cooldown_ns) continue;
        rapid = elapsed < e.cooldown_ns + kRapidWindowNs;
        if (rapid && e.rapid_respawns >= 2) {
          e.skipped = true;
          continue;
        }
      }
      if (killer(cands[i].host, SIGKILL) != 0) continue;
      ++killed;
      if (match >= 0) {
        JetsamBackoffEntry& e = g_jetsam_backoff[match];
        if (rapid) {
          ++e.rapid_respawns;
          e.cooldown_ns = e.cooldown_ns * 2 <= kMaxCooldownNs ? e.cooldown_ns * 2 : kMaxCooldownNs;
        } else {
          e.rapid_respawns = 0;
          e.cooldown_ns = kBaseCooldownNs;
        }
        e.last_kill_ns = now;
      } else if (free_slot >= 0) {
        g_jetsam_backoff[free_slot] = {vh, now, kBaseCooldownNs, 0, false};
      }
      logf("ikernel: jetsam-idle: pid %d (%s, host %d, band %d, %s) reaped at memory level %ld "
           "(available %ld of %ld kB)",
           cands[i].pid, cands[i].path, cands[i].host, cands[i].band,
           kind == 0 ? "suspended-appex" : "clean-idle-daemon", pct, avail_kb, total_kb);
    }
  }
  return killed;
}

void shed_under_pressure() {
  static std::atomic<int64_t> last_ns{0};
  const int64_t now = steady_now_ns();'''),
          ('''  g->mem_level = static_cast<int32_t>(pct);
  if (pct >= 12) return;''',
           '''  g->mem_level = static_cast<int32_t>(pct);
  if (g_jetsam_enabled) {
    static std::atomic<int64_t> last_idle_ns{0};
    int64_t last_idle = last_idle_ns.load();
    if (now - last_idle >= 10000000000LL && last_idle_ns.compare_exchange_strong(last_idle, now))
      jetsam_reclaim_idle(now, pct, avail_kb, total_kb);
  }
  if (pct >= 12) return;'''),
          ('      if (gp.find(".appex/") != std::string_view::npos)\n'
           '        tier = 0;  // on-demand extension: shed first, restarted when asked again\n',
           '      if (gp.find(".appex/") != std::string_view::npos && !is_jetsam_protected_path(p.path))\n'
           '        tier = 0;  // on-demand extension: shed first, restarted when asked again\n'),
          ('''trap::Sys suspend_resume(int32_t pid, bool suspend) {
  shm::Hold h(g->lock);
  Proc* p = by_pid(pid);
  if (!p) return trap::Sys::fail(d::ESRCH_);
  if (suspend) {
    __atomic_add_fetch(&p->suspend_count, 1, __ATOMIC_RELEASE);
  } else if (p->suspend_count > 0) {
    __atomic_sub_fetch(&p->suspend_count, 1, __ATOMIC_RELEASE);
    shm::wake_all(&p->suspend_seq);
  }
  return trap::Sys::ok();
}''',
           '''void set_jetsam_band(int32_t pid, int32_t band) {
  if (!g) return;
  shm::Hold h(g->lock);
  Proc* p = by_pid(pid ? pid : self().pid);
  if (p) p->jetsam_band = band;
}

void dirty_control(int32_t pid, uint32_t flavor, uint32_t arg, uint32_t* out_flags) {
  if (!g) {
    if (out_flags) *out_flags = 0;
    return;
  }
  const int64_t now = steady_now_ns();
  shm::Hold h(g->lock);
  Proc* p = by_pid(pid ? pid : self().pid);
  if (!p) {
    if (out_flags) *out_flags = 0;
    return;
  }
  switch (flavor) {
    case 1:  // PROC_DIRTYCONTROL_TRACK
      if (arg & 1u) {
        p->dirty_flags = (p->dirty_flags & 4u) | 1u | (arg & 2u);
        if (arg & 8u) {  // PROC_DIRTY_LAUNCH_IN_PROGRESS
          p->dirty_flags |= 4u;
          p->clean_since_ns = 0;
        } else if (!(p->dirty_flags & 4u) && p->clean_since_ns == 0) {
          p->clean_since_ns = now;
        }
      } else {
        p->dirty_flags = 0;
        p->clean_since_ns = 0;
      }
      break;
    case 2:  // PROC_DIRTYCONTROL_SET
      if (arg != 0) {
        p->dirty_flags |= 4u;
        p->clean_since_ns = 0;
      } else {
        p->dirty_flags &= ~4u;
        if (p->clean_since_ns == 0) p->clean_since_ns = now;
      }
      break;
    case 3:  // PROC_DIRTYCONTROL_GET
      if (out_flags) *out_flags = p->dirty_flags & 7u;
      break;
    case 4:  // PROC_DIRTYCONTROL_CLEAR
      p->dirty_flags &= ~4u;
      if (p->clean_since_ns == 0) p->clean_since_ns = now;
      break;
    default:
      break;
  }
}

trap::Sys suspend_resume(int32_t pid, bool suspend) {
  const int64_t now = steady_now_ns();
  shm::Hold h(g->lock);
  Proc* p = by_pid(pid);
  if (!p) return trap::Sys::fail(d::ESRCH_);
  if (suspend) {
    if (__atomic_add_fetch(&p->suspend_count, 1, __ATOMIC_RELEASE) == 1 || p->suspended_since_ns == 0)
      p->suspended_since_ns = now;
  } else if (p->suspend_count > 0) {
    if (__atomic_sub_fetch(&p->suspend_count, 1, __ATOMIC_RELEASE) == 0)
      p->suspended_since_ns = 0;
    shm::wake_all(&p->suspend_seq);
  }
  return trap::Sys::ok();
}'''))
    patch('bsd_misc.cpp',
          ('''        case 2:   // SET_PRIORITY_PROPERTIES
        default:
          ILOG(kTrap, "  memorystatus_control cmd %u pid %d", cmd, static_cast<int>(a[1]));
          *out = Sys::ok(0);
          return true;''',
           '''        case 2:   // MEMORYSTATUS_CMD_SET_PRIORITY_PROPERTIES
          if (a[3] && a[4] >= 4) {
            int32_t prio = 0;
            memcpy(&prio, gp<uint8_t>(a[3]), 4);
            proc::set_jetsam_band(static_cast<int32_t>(a[1]), prio);
          }
          *out = Sys::ok(0);
          return true;
        case 6:   // MEMORYSTATUS_CMD_SET_JETSAM_TASK_LIMIT
          if (a[3] && a[4] >= 4) {
            int32_t band = 0;
            memcpy(&band, gp<uint8_t>(a[3]), 4);
            proc::set_jetsam_band(static_cast<int32_t>(a[1]), band);
          } else {
            proc::set_jetsam_band(static_cast<int32_t>(a[1]), static_cast<int32_t>(a[2]));
          }
          *out = Sys::ok(0);
          return true;
        default:
          ILOG(kTrap, "  memorystatus_control cmd %u pid %d", cmd, static_cast<int>(a[1]));
          *out = Sys::ok(0);
          return true;'''))
    patch('bsd_proc.cpp',
          ('''    case 5:   // SETCONTROL
    case 8:   // DIRTYCONTROL
    case 0xf: // SET_DYLD_IMAGES
    case 0xe: // UDATA_INFO
      return Sys::ok();''',
           '''    case 8: {  // DIRTYCONTROL
      int32_t target = pid ? pid : self;
      uint32_t df = static_cast<uint32_t>(flavor);
      if (df == 3) {  // PROC_DIRTYCONTROL_GET
        uint32_t flags = 0;
        proc::dirty_control(target, 3, 0, &flags);
        if (buf && cap >= 4) memcpy(reinterpret_cast<void*>(buf), &flags, 4);
        return Sys::ok(flags);
      }
      proc::dirty_control(target, df, static_cast<uint32_t>(a[3]), nullptr);
      return Sys::ok();
    }
    case 5:   // SETCONTROL
    case 0xf: // SET_DYLD_IMAGES
    case 0xe: // UDATA_INFO
      return Sys::ok();'''))
    patch('main.cpp',
          ('  const char* scratch = nullptr;\n',
           '  const char* scratch = nullptr;\n'
           '  int jetsam_cli = -1;\n'),
          ('    else if (!strcmp(argv[i], "--scratch") && i + 1 < argc) scratch = argv[++i];\n',
           '    else if (!strcmp(argv[i], "--jetsam") || !strcmp(argv[i], "--jetsam=1")) jetsam_cli = 1;\n'
           '    else if (!strcmp(argv[i], "--jetsam=off") || !strcmp(argv[i], "--jetsam=0")) jetsam_cli = 0;\n'
           '    else if (!strcmp(argv[i], "--scratch") && i + 1 < argc) scratch = argv[++i];\n'),
          ('  if (!root || i >= argc) usage();\n',
           '''  if (!root || i >= argc) usage();
  if (jetsam_cli >= 0) {
    proc::g_jetsam_enabled = jetsam_cli != 0;
  } else if (const char* env_j = getenv("TABPHONE_JETSAM")) {
    proc::g_jetsam_enabled = !strcmp(env_j, "1");
  }
'''))

print('Applied v31-ikernel to', kernel.parent)
