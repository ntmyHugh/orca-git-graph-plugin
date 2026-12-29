/*
 * Pure UI helpers shared by the Source Control panel and the Git Graph editor.
 * Loaded as a plain browser script (window.UICore) and loaded from Node by the
 * parity tests (module.exports), so the same code under test runs in the frame.
 *
 * Part of this file adapts small pure helpers from mhutchie/vscode-git-graph
 * v1.4.6 (MIT), commit e56379d616f8b0b8ee075497948131c31639f6b1:
 * date formatting (Date & Time / Date Only / Relative), ref-name validation
 * and context-menu boundary positioning. See docs/reference/mhutchie-1.4.6.
 */
(function (root, factory) {
  var api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.UICore = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

  var DEFAULT_PALETTE = [
    '#0085d9',
    '#d9008f',
    '#00d90a',
    '#d98500',
    '#a300d9',
    '#ff0000',
    '#00d9d9',
    '#d9d900'
  ]

  var EMOJI = {
    '+1': '👍',
    '-1': '👎',
    alien: '👽',
    art: '🎨',
    bug: '🐛',
    bulb: '💡',
    chart: '📊',
    check: '✅',
    checkered_flag: '🏁',
    construction: '🚧',
    fire: '🔥',
    gear: '⚙️',
    globe: '🌐',
    guard: '💂',
    heart: '❤️',
    heavy_check_mark: '✔️',
    hourglass: '⌛',
    information_source: 'ℹ️',
    key: '🔑',
    lock: '🔒',
    mag: '🔍',
    memo: '📝',
    package: '📦',
    pencil: '📝',
    pushpin: '📌',
    recycle: '♻️',
    rocket: '🚀',
    rotating_light: '🚨',
    shield: '🛡️',
    sparkles: '✨',
    star: '⭐',
    tada: '🎉',
    test_tube: '🧪',
    trash: '🗑️',
    triangular_flag_on_post: '🚩',
    warning: '⚠️',
    wrench: '🔧',
    x: '❌',
    zap: '⚡',
    arrow_up: '⬆️',
    arrow_down: '⬇️',
    arrow_left: '⬅️',
    arrow_right: '➡️',
    boom: '💥',
    clap: '👏',
    eyes: '👀',
    facepalm: '🤦',
    construction_worker: '👷',
    green_heart: '💚',
    broken_heart: '💔',
    white_check_mark: '✅',
    heavy_plus_sign: '➕',
    heavy_minus_sign: '➖',
    book: '📖',
    books: '📚',
    clipboard: '📋',
    computer: '💻',
    floppy_disk: '💾',
    hammer: '🔨',
    link: '🔗',
    loudspeaker: '📢',
    new: '🆕',
    question: '❓',
    speech_balloon: '💬',
    stopwatch: '⏱️',
    sunglasses: '😎',
    trophy: '🏆',
    twisted_rightwards_arrows: '🔀',
    rewind: '⏪',
    fast_forward: '⏩',
    headphones: '🎧',
    sunny: '☀️',
    rainbow: '🌈',
    coffee: '☕',
    cookie: '🍪',
    muscle: '💪',
    pray: '🙏',
    thumbsup: '👍',
    thumbsdown: '👎'
  }

  function pad2(n) {
    return String(n).padStart(2, '0')
  }

  function formatDate(ms, format, now) {
    if (!ms) return ''
    var d = new Date(ms)
    if (isNaN(d.getTime())) return ''
    var dateStr = d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear()
    var timeStr = pad2(d.getHours()) + ':' + pad2(d.getMinutes())
    if (format === 'Date Only') return dateStr
    if (format === 'Relative') {
      var diff = Math.round((typeof now === 'number' ? now : Date.now()) / 1000) - Math.round(ms / 1000)
      if (diff < 0) diff = 0
      var unit
      if (diff < 60) {
        unit = 'second'
      } else if (diff < 3600) {
        unit = 'minute'
        diff /= 60
      } else if (diff < 86400) {
        unit = 'hour'
        diff /= 3600
      } else if (diff < 604800) {
        unit = 'day'
        diff /= 86400
      } else if (diff < 2629800) {
        unit = 'week'
        diff /= 604800
      } else if (diff < 31557600) {
        unit = 'month'
        diff /= 2629800
      } else {
        unit = 'year'
        diff /= 31557600
      }
      diff = Math.round(diff)
      return diff + ' ' + unit + (diff !== 1 ? 's' : '') + ' ago'
    }
    return dateStr + ' ' + timeStr
  }

  // Ref-name validation adapted from mhutchie/vscode-git-graph v1.4.6 web/main.ts.
  var REF_INVALID = /^[-\/]|[\\" ><~^:?*[\]]|\.\.|\/\/|\/\.|@\{|[.\/]$|\.lock$|^@$/

  function validateRefName(name) {
    var value = String(name === undefined || name === null ? '' : name)
    if (!value.trim()) return false
    return !REF_INVALID.test(value)
  }

  function emojify(text) {
    if (!text || text.indexOf(':') === -1) return text
    return String(text).replace(/:([a-z0-9_+-]+):/gi, function (full, code) {
      return EMOJI[code] || EMOJI[code.toLowerCase()] || full
    })
  }

  function commitTypePrefix(commit) {
    var subject = String(commit.subject || '').trim()
    if (commit.parents && commit.parents.length > 1) {
      return subject.indexOf('🔀') === 0 ? '' : '🔀 '
    }
    if (/^revert(\(|:|\s|$)/i.test(subject) || /^Revert "/.test(subject) || /^revert\b/i.test(subject)) {
      return subject.indexOf('⏪') === 0 ? '' : '⏪ '
    }
    return ''
  }

  var STATUS_LABELS = {
    U: 'Untracked',
    M: 'Modified',
    A: 'Added',
    D: 'Deleted',
    R: 'Renamed',
    C: 'Copied',
    T: 'Type Changed',
    '?': 'Untracked'
  }

  function statusLabel(code) {
    return STATUS_LABELS[code] || 'Modified'
  }

  function statusBadge(item, staged) {
    if (item.index === '?' || item.worktree === '?') return { code: 'U', label: 'Untracked' }
    var raw = staged ? item.index : item.worktree
    var letter = String(raw || 'M').trim() || 'M'
    return { code: letter, label: statusLabel(letter) }
  }

  function splitChanges(changes) {
    var staged = []
    var unstaged = []
    ;(changes || []).forEach(function (change) {
      var isUntracked = change.index === '?' || change.worktree === '?'
      if (isUntracked) {
        unstaged.push(change)
        return
      }
      if (change.index !== ' ' && change.index !== '!') staged.push(change)
      if (change.worktree !== ' ' && change.worktree !== '!') unstaged.push(change)
    })
    return { staged: staged, unstaged: unstaged }
  }

  function buildFileTree(items) {
    var root = { name: '', dirs: new Map(), files: [] }
    ;(items || []).forEach(function (item) {
      var parts = String(item.path || '').split('/')
      var node = root
      for (var i = 0; i < parts.length - 1; i++) {
        var part = parts[i]
        if (!part) continue
        var dir = node.dirs.get(part)
        if (!dir) {
          dir = { name: part, dirs: new Map(), files: [] }
          node.dirs.set(part, dir)
        }
        node = dir
      }
      var name = parts[parts.length - 1]
      node.files.push({ name: name, path: item.path, code: item.code, label: item.label })
    })
    var sortNode = function (node) {
      node.files.sort(function (a, b) {
        return a.name.localeCompare(b.name)
      })
      var names = Array.from(node.dirs.keys()).sort(function (a, b) {
        return a.localeCompare(b)
      })
      var sorted = new Map()
      names.forEach(function (name) {
        var child = node.dirs.get(name)
        sortNode(child)
        sorted.set(name, child)
      })
      node.dirs = sorted
    }
    sortNode(root)
    return root
  }

  function parsePatchSections(patch) {
    var sections = []
    if (!patch) return sections
    var current = null
    var lines = String(patch).split(/\r?\n/)
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]
      if (line.indexOf('diff --git ') === 0) {
        var m = /^diff --git a\/(.*?) b\/(.*)$/.exec(line)
        current = {
          path: m ? m[2] : line.slice(11),
          oldPath: m ? m[1] : undefined,
          header: line,
          lines: [],
          additions: 0,
          deletions: 0
        }
        sections.push(current)
        continue
      }
      if (!current) {
        current = { path: '', oldPath: undefined, header: '', lines: [], additions: 0, deletions: 0 }
        sections.push(current)
      }
      current.lines.push(line)
      if (line.indexOf('rename from ') === 0) current.oldPath = line.slice('rename from '.length)
      if (line.indexOf('rename to ') === 0) current.path = line.slice('rename to '.length)
      if (line[0] === '+' && line.indexOf('+++') !== 0) current.additions++
      else if (line[0] === '-' && line.indexOf('---') !== 0) current.deletions++
    }
    return sections
  }

  function parseDiffLines(patch) {
    var out = []
    if (!patch) return out
    var lines = String(patch).split(/\r?\n/)
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]
      var type = 'context'
      if (line.indexOf('diff --git ') === 0 || line.indexOf('index ') === 0) type = 'meta'
      else if (
        line.indexOf('--- ') === 0 ||
        line.indexOf('+++ ') === 0 ||
        line.indexOf('new file') === 0 ||
        line.indexOf('deleted file') === 0 ||
        line.indexOf('similarity index') === 0 ||
        line.indexOf('rename from ') === 0 ||
        line.indexOf('rename to ') === 0 ||
        line.indexOf('Binary files') === 0 ||
        line.indexOf('old mode') === 0 ||
        line.indexOf('new mode') === 0
      )
        type = 'meta'
      else if (line.indexOf('@@') === 0) type = 'hunk'
      else if (line[0] === '+' && line.indexOf('+++') !== 0) type = 'add'
      else if (line[0] === '-' && line.indexOf('---') !== 0) type = 'del'
      else if (line.indexOf('\\ No newline') === 0) type = 'meta'
      out.push({ type: type, text: line })
    }
    return out
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  function findMatches(text, query, options) {
    var haystack = String(text || '')
    var needle = String(query || '')
    if (!needle) return []
    var opts = options || {}
    var matches = []
    if (opts.regex) {
      var flags = opts.caseSensitive ? 'g' : 'gi'
      var re
      try {
        re = new RegExp(needle, flags)
      } catch (e) {
        return []
      }
      var m
      while ((m = re.exec(haystack)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex += 1
          if (re.lastIndex > haystack.length) break
          continue
        }
        matches.push({ start: m.index, end: m.index + m[0].length })
      }
      return matches
    }
    var hay = opts.caseSensitive ? haystack : haystack.toLowerCase()
    var queryValue = opts.caseSensitive ? needle : needle.toLowerCase()
    var from = 0
    while (from <= hay.length - queryValue.length) {
      var idx = hay.indexOf(queryValue, from)
      if (idx === -1) break
      matches.push({ start: idx, end: idx + needle.length })
      from = idx + Math.max(1, needle.length)
    }
    return matches
  }

  function commitSearchFields(commit, dateText) {
    var fields = []
    fields.push(String(commit.subject || ''))
    fields.push(dateText || formatDate(commit.authorDate))
    fields.push(String(commit.author || ''))
    fields.push(String(commit.hash || ''))
    ;(commit.refs || []).forEach(function (ref) {
      fields.push(String(ref.name || ''))
      if (ref.fullName) fields.push(String(ref.fullName))
    })
    return fields
  }

  function commitMatches(commit, query, dateText, options) {
    var needle = String(query || '').trim()
    if (!needle) return false
    var opts = options || {}
    var fields = commitSearchFields(commit, dateText)
    for (var i = 0; i < fields.length; i++) {
      if (findMatches(fields[i], needle, opts).length > 0) return true
    }
    return false
  }

  // Context-menu placement adapted from mhutchie/vscode-git-graph v1.4.6
  // web/main.ts showContextMenu (flip when the menu would leave the viewport).
  function menuPosition(anchor, menu, viewport) {
    var a = anchor || { left: 0, top: 0 }
    var m = menu || { width: 0, height: 0 }
    var v = viewport || { width: 1024, height: 768 }
    var left = a.left + 2
    if (left + m.width > v.width - 4) left = a.left - m.width - 2
    left = Math.max(4, Math.min(left, Math.max(4, v.width - m.width - 4)))
    var top = a.top + 2
    if (top + m.height > v.height - 4) top = a.top - m.height - 2
    top = Math.max(4, Math.min(top, Math.max(4, v.height - m.height - 4)))
    return { left: left, top: top }
  }

  // Fold long ref lists so the commit subject keeps visible room in the
  // Description column (ref pills + hidden "+N" counter).
  function foldRefs(refs, maxVisible) {
    var list = Array.isArray(refs) ? refs : []
    var max = typeof maxVisible === 'number' && maxVisible > 0 ? maxVisible : 4
    if (list.length <= max) return { visible: list.slice(), hidden: [] }
    return { visible: list.slice(0, max), hidden: list.slice(max) }
  }

  function globToRegExp(pattern) {
    var escaped = String(pattern || '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
    escaped = escaped.replace(/\*/g, '.*').replace(/\?/g, '.')
    return new RegExp('^' + escaped + '$')
  }

  function matchBranchGlob(name, patterns) {
    var list = Array.isArray(patterns) ? patterns : String(patterns || '').split(/[\s,]+/)
    var cleaned = list
      .map(function (p) {
        return String(p || '').trim()
      })
      .filter(Boolean)
    if (cleaned.length === 0) return true
    for (var i = 0; i < cleaned.length; i++) {
      try {
        if (globToRegExp(cleaned[i]).test(name)) return true
      } catch (e) {
        /* ignore invalid pattern */
      }
    }
    return false
  }

  function splitDiffLines(text) {
    if (text === null || text === undefined) return []
    var value = String(text)
    if (value === '') return []
    var lines = value.split(/\r?\n/)
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
    return lines
  }

  function computeLineDiff(oldText, newText) {
    var a = splitDiffLines(oldText)
    var b = splitDiffLines(newText)
    var n = a.length
    var m = b.length
    var ops = []
    if (n * m > 4000000) {
      for (var x = 0; x < n; x++) ops.push({ type: 'del', text: a[x], oldLine: x + 1 })
      for (var y = 0; y < m; y++) ops.push({ type: 'add', text: b[y], newLine: y + 1 })
      return ops
    }
    var width = m + 1
    var dp = new Uint32Array((n + 1) * width)
    for (var i = n - 1; i >= 0; i--) {
      for (var j = m - 1; j >= 0; j--) {
        dp[i * width + j] =
          a[i] === b[j]
            ? dp[(i + 1) * width + (j + 1)] + 1
            : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)])
      }
    }
    i = 0
    j = 0
    var oldLine = 1
    var newLine = 1
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ type: 'equal', text: a[i], oldLine: oldLine++, newLine: newLine++ })
        i++
        j++
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        ops.push({ type: 'del', text: a[i], oldLine: oldLine++ })
        i++
      } else {
        ops.push({ type: 'add', text: b[j], newLine: newLine++ })
        j++
      }
    }
    while (i < n) {
      ops.push({ type: 'del', text: a[i], oldLine: oldLine++ })
      i++
    }
    while (j < m) {
      ops.push({ type: 'add', text: b[j], newLine: newLine++ })
      j++
    }
    return ops
  }

  function buildSideBySide(oldText, newText) {
    var ops = computeLineDiff(oldText, newText)
    var rows = []
    var idx = 0
    while (idx < ops.length) {
      var op = ops[idx]
      if (op.type === 'equal') {
        rows.push({
          left: { type: 'equal', text: op.text, line: op.oldLine },
          right: { type: 'equal', text: op.text, line: op.newLine }
        })
        idx++
        continue
      }
      var dels = []
      var adds = []
      while (idx < ops.length && ops[idx].type === 'del') {
        dels.push(ops[idx])
        idx++
      }
      while (idx < ops.length && ops[idx].type === 'add') {
        adds.push(ops[idx])
        idx++
      }
      if (dels.length === 0 && adds.length === 0) {
        idx++
        continue
      }
      var count = Math.max(dels.length, adds.length)
      for (var k = 0; k < count; k++) {
        rows.push({
          left: dels[k]
            ? { type: 'del', text: dels[k].text, line: dels[k].oldLine }
            : { type: 'empty', text: '', line: null },
          right: adds[k]
            ? { type: 'add', text: adds[k].text, line: adds[k].newLine }
            : { type: 'empty', text: '', line: null }
        })
      }
    }
    return rows
  }

  // ---- Source-code diff model (Git Diff custom editor) ----------------------
  // Builds full-source rows from oldText/newText (not patch text): inline rows
  // with old/new line numbers, paired side-by-side rows, change blocks for
  // navigation, word-level changed spans for paired lines, and a best-effort
  // syntax tokenizer. Everything here is pure so the frame and Node tests share it.

  function wordSet(words) {
    var map = Object.create(null)
    var list = String(words || '').split(/\s+/)
    for (var i = 0; i < list.length; i++) if (list[i]) map[list[i]] = true
    return map
  }

  function makeClikeDef(keywords, constants, types, extra) {
    var def = {
      family: 'clike',
      keywords: wordSet(keywords),
      constants: wordSet(constants),
      types: wordSet(types),
      uppercaseType: true,
      lineComment: '//',
      block: true,
      strings: ["'", '"', '`']
    }
    if (extra) for (var key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) def[key] = extra[key]
    return def
  }

  var JS_KEYWORDS =
    'async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield'
  var JS_CONSTANTS = 'true false null undefined NaN Infinity'
  var JS_TYPES =
    'Array Boolean Date Error Function JSON Map Math Number Object Promise Proxy Reflect RegExp Set String Symbol WeakMap WeakSet BigInt Intl Record Partial Readonly Pick Omit'
  var LANG_DEFS = {
    js: makeClikeDef(JS_KEYWORDS, JS_CONSTANTS, JS_TYPES),
    ts: makeClikeDef(
      JS_KEYWORDS +
        ' abstract as asserts declare enum implements infer interface is keyof namespace override private protected public readonly satisfies type unique',
      JS_CONSTANTS,
      JS_TYPES + ' any bigint boolean never number object string symbol unknown void'
    ),
    python: makeClikeDef(
      'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case',
      'True False None self cls Ellipsis NotImplemented',
      'int float str bool list dict set tuple bytes bytearray object Exception ValueError TypeError KeyError',
      { lineComment: '#', block: false, strings: ["'", '"'], tripleStrings: true }
    ),
    go: makeClikeDef(
      'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var',
      'true false iota nil',
      'bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any comparable',
      { strings: ["'", '"', '`'] }
    ),
    rust: makeClikeDef(
      'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while',
      'true false',
      'bool char str i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 String Vec Option Result Box',
      { strings: ["'", '"'] }
    ),
    java: makeClikeDef(
      'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield',
      'true false null',
      'String Object Integer Long Double Float Boolean Character Byte Short Void List Map Set Optional Stream Exception RuntimeException',
      { strings: ["'", '"'] }
    ),
    kotlin: makeClikeDef(
      'as break class continue do else for fun if in interface is object package return super this throw try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg',
      'true false null',
      'Any Unit Nothing String Int Long Double Float Boolean Char List Map Set Array Byte Short',
      { strings: ["'", '"'] }
    ),
    c: makeClikeDef(
      'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Alignas _Alignof _Atomic _Bool _Complex _Generic _Imaginary _Noreturn _Static_assert _Thread_local',
      'true false NULL',
      'size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t FILE',
      { strings: ["'", '"'] }
    ),
    cpp: makeClikeDef(
      'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while alignas alignof and and_eq asm bitand bitor bool catch char8_t char16_t char32_t class compl concept consteval constexpr constinit const_cast co_await co_return co_yield decltype delete dynamic_cast explicit export false friend mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public reinterpret_cast requires static_assert static_cast template this thread_local throw true try typeid typename using virtual wchar_t xor xor_eq',
      'true false nullptr NULL',
      'std string vector map set unordered_map unique_ptr shared_ptr weak_ptr size_t int8_t int32_t int64_t uint8_t uint32_t uint64_t',
      { strings: ["'", '"'] }
    ),
    csharp: makeClikeDef(
      'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while async await record init var get set value when where yield',
      'true false null',
      'String Object Int32 Int64 Boolean Double Decimal List Dictionary Task IEnumerable Exception',
      { strings: ["'", '"'] }
    ),
    shell: makeClikeDef(
      'if then else elif fi for in do done case esac while until function select time coproc break continue return exit export readonly local declare typeset unset shift eval exec trap set alias unalias source true false',
      'true false',
      '',
      { lineComment: '#', block: false, strings: ["'", '"'], variable: true, uppercaseType: false }
    ),
    sql: makeClikeDef(
      'select from where insert into update delete create alter drop table index view join left right inner outer full cross on group by order having limit offset union all distinct as and or not null is in like between exists case when then else end values set primary key foreign references default constraint unique check column add modify rename truncate begin commit rollback transaction grant revoke',
      'true false null',
      '',
      { lineComment: '--', block: true, strings: ["'", '"'], caseInsensitive: true, uppercaseType: false }
    ),
    json: { family: 'json' },
    css: { family: 'css' },
    html: { family: 'html' },
    markdown: { family: 'markdown' },
    yaml: { family: 'keyvalue', commentChars: '#', constants: wordSet('true false null yes no on off ~') },
    toml: { family: 'keyvalue', commentChars: '#', constants: wordSet('true false') },
    ini: { family: 'keyvalue', commentChars: '#;', constants: wordSet('true false null yes no on off') },
    plain: { family: 'plain' }
  }

  function detectLanguage(filePath) {
    var p = String(filePath || '').toLowerCase()
    var base = p.split(/[\\/]/).pop() || ''
    if (base === 'dockerfile' || base.indexOf('dockerfile.') === 0) return 'shell'
    if (base === '.bashrc' || base === '.zshrc' || base === '.profile') return 'shell'
    var dot = base.lastIndexOf('.')
    var ext = dot > 0 ? base.slice(dot + 1) : ''
    if (ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts') return 'ts'
    if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return 'js'
    if (ext === 'json' || ext === 'jsonc') return 'json'
    if (ext === 'css' || ext === 'scss' || ext === 'less') return 'css'
    if (ext === 'html' || ext === 'htm' || ext === 'xml' || ext === 'svg' || ext === 'xsd' || ext === 'xsl') return 'html'
    if (ext === 'md' || ext === 'mdx' || ext === 'markdown') return 'markdown'
    if (ext === 'py' || ext === 'pyi') return 'python'
    if (ext === 'go') return 'go'
    if (ext === 'rs') return 'rust'
    if (ext === 'java') return 'java'
    if (ext === 'kt' || ext === 'kts') return 'kotlin'
    if (ext === 'c' || ext === 'h') return 'c'
    if (ext === 'cpp' || ext === 'cc' || ext === 'cxx' || ext === 'hpp' || ext === 'hh' || ext === 'hxx') return 'cpp'
    if (ext === 'cs') return 'csharp'
    if (ext === 'sh' || ext === 'bash' || ext === 'zsh' || ext === 'fish') return 'shell'
    if (ext === 'yml' || ext === 'yaml') return 'yaml'
    if (ext === 'toml') return 'toml'
    if (ext === 'ini' || ext === 'cfg' || ext === 'properties' || ext === 'conf') return 'ini'
    if (ext === 'sql') return 'sql'
    return 'plain'
  }

  function pushToken(out, text, cls) {
    if (!text) return
    cls = cls || ''
    if (out.length && out[out.length - 1].cls === cls) out[out.length - 1].text += text
    else out.push({ text: text, cls: cls })
  }
  function tokenizeClikeLine(line, def, state) {
    var out = []
    var i = 0
    var len = line.length
    while (i < len) {
      if (state.blockComment) {
        var blockEnd = line.indexOf('*/', i)
        if (blockEnd === -1) {
          pushToken(out, line.slice(i), 'tok-comment')
          return out
        }
        pushToken(out, line.slice(i, blockEnd + 2), 'tok-comment')
        i = blockEnd + 2
        state.blockComment = false
        continue
      }
      if (state.tripleDelim) {
        var tripleEnd = line.indexOf(state.tripleDelim, i)
        if (tripleEnd === -1) {
          pushToken(out, line.slice(i), 'tok-string')
          return out
        }
        pushToken(out, line.slice(i, tripleEnd + 3), 'tok-string')
        i = tripleEnd + 3
        state.tripleDelim = null
        continue
      }
      var rest = line.slice(i)
      if (def.lineComment && rest.indexOf(def.lineComment) === 0) {
        pushToken(out, rest, 'tok-comment')
        return out
      }
      if (def.block && rest.indexOf('/*') === 0) {
        var commentEnd = line.indexOf('*/', i + 2)
        if (commentEnd === -1) {
          pushToken(out, rest, 'tok-comment')
          state.blockComment = true
          return out
        }
        pushToken(out, line.slice(i, commentEnd + 2), 'tok-comment')
        i = commentEnd + 2
        continue
      }
      if (def.tripleStrings) {
        var triple = rest.indexOf("'''") === 0 ? "'''" : rest.indexOf('"""') === 0 ? '"""' : null
        if (triple) {
          var closeTriple = line.indexOf(triple, i + 3)
          if (closeTriple === -1) {
            pushToken(out, rest, 'tok-string')
            state.tripleDelim = triple
            return out
          }
          pushToken(out, line.slice(i, closeTriple + 3), 'tok-string')
          i = closeTriple + 3
          continue
        }
      }
      var ch = line[i]
      if (def.variable && ch === '$') {
        var varMatch = /^\$[A-Za-z_][A-Za-z0-9_]*|^\$\{[^}]*\}|^\$[0-9@*#?$!-]/.exec(rest)
        var varText = varMatch ? varMatch[0] : ch
        pushToken(out, varText, 'tok-variable')
        i += varText.length
        continue
      }
      if (def.strings.indexOf(ch) !== -1) {
        var quote = ch
        var j = i + 1
        while (j < len) {
          if (line[j] === '\\') {
            j += 2
            continue
          }
          if (line[j] === quote) {
            j++
            break
          }
          j++
        }
        pushToken(out, line.slice(i, j), 'tok-string')
        i = j
        continue
      }
      if ((ch >= '0' && ch <= '9') || (ch === '.' && line[i + 1] >= '0' && line[i + 1] <= '9')) {
        var numMatch = /^(?:0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?[nflLuU]*)/.exec(rest)
        var numText = numMatch ? numMatch[0] : ch
        pushToken(out, numText, 'tok-number')
        i += numText.length
        continue
      }
      if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === '$') {
        var wordMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(rest)
        var word = wordMatch[0]
        var lookup = def.caseInsensitive ? word.toLowerCase() : word
        var prevSlice = line.slice(0, i).replace(/\s+$/, '')
        var prev = prevSlice.slice(-1)
        var after = i + word.length
        while (after < len && /\s/.test(line[after])) after++
        var next = line[after]
        if (def.keywords[lookup]) pushToken(out, word, 'tok-keyword')
        else if (def.constants[lookup]) pushToken(out, word, 'tok-constant')
        else if (def.types[lookup] || (def.uppercaseType && /^[A-Z]/.test(word))) pushToken(out, word, 'tok-type')
        else if (next === '(') pushToken(out, word, 'tok-function')
        else if (prev === '.') pushToken(out, word, 'tok-property')
        else pushToken(out, word, '')
        i += word.length
        continue
      }
      pushToken(out, ch, '')
      i++
    }
    return out
  }

  function tokenizeJsonLine(line) {
    var out = []
    var i = 0
    var len = line.length
    while (i < len) {
      var ch = line[i]
      var rest = line.slice(i)
      if (ch === '"') {
        var j = i + 1
        while (j < len) {
          if (line[j] === '\\') {
            j += 2
            continue
          }
          if (line[j] === '"') {
            j++
            break
          }
          j++
        }
        var after = j
        while (after < len && /\s/.test(line[after])) after++
        pushToken(out, line.slice(i, j), line[after] === ':' ? 'tok-property' : 'tok-string')
        i = j
        continue
      }
      if ((ch >= '0' && ch <= '9') || (ch === '-' && line[i + 1] >= '0' && line[i + 1] <= '9')) {
        var numMatch = /^-?[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?/.exec(rest)
        var numText = numMatch ? numMatch[0] : ch
        pushToken(out, numText, 'tok-number')
        i += numText.length
        continue
      }
      var wordMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(rest)
      if (wordMatch) {
        var word = wordMatch[0]
        pushToken(out, word, word === 'true' || word === 'false' || word === 'null' ? 'tok-constant' : '')
        i += word.length
        continue
      }
      pushToken(out, ch, '')
      i++
    }
    return out
  }

  function tokenizeCssLine(line, state) {
    var out = []
    var i = 0
    var len = line.length
    while (i < len) {
      if (state.blockComment) {
        var blockEnd = line.indexOf('*/', i)
        if (blockEnd === -1) {
          pushToken(out, line.slice(i), 'tok-comment')
          return out
        }
        pushToken(out, line.slice(i, blockEnd + 2), 'tok-comment')
        i = blockEnd + 2
        state.blockComment = false
        continue
      }
      var rest = line.slice(i)
      if (rest.indexOf('/*') === 0) {
        var commentEnd = line.indexOf('*/', i + 2)
        if (commentEnd === -1) {
          pushToken(out, rest, 'tok-comment')
          state.blockComment = true
          return out
        }
        pushToken(out, line.slice(i, commentEnd + 2), 'tok-comment')
        i = commentEnd + 2
        continue
      }
      if (rest.indexOf('//') === 0) {
        pushToken(out, rest, 'tok-comment')
        return out
      }
      var ch = line[i]
      if (ch === '"' || ch === "'") {
        var j = i + 1
        while (j < len) {
          if (line[j] === '\\') {
            j += 2
            continue
          }
          if (line[j] === ch) {
            j++
            break
          }
          j++
        }
        pushToken(out, line.slice(i, j), 'tok-string')
        i = j
        continue
      }
      if (ch === '#' && /[0-9a-fA-F]/.test(line[i + 1] || '')) {
        var hexMatch = /^#[0-9a-fA-F]{3,8}\b/.exec(rest)
        if (hexMatch) {
          pushToken(out, hexMatch[0], 'tok-number')
          i += hexMatch[0].length
          continue
        }
      }
      if ((ch >= '0' && ch <= '9') || (ch === '.' && line[i + 1] >= '0' && line[i + 1] <= '9')) {
        var numMatch = /^(?:\d+\.?\d*|\.\d+)(?:%|[a-zA-Z]+)?/.exec(rest)
        var numText = numMatch ? numMatch[0] : ch
        pushToken(out, numText, 'tok-number')
        i += numText.length
        continue
      }
      if (ch === '@' || ch === '$') {
        var atMatch = /^[@$][A-Za-z0-9_-]*/.exec(rest)
        pushToken(out, atMatch ? atMatch[0] : ch, 'tok-keyword')
        i += atMatch ? atMatch[0].length : 1
        continue
      }
      var identMatch = /^[A-Za-z_-][A-Za-z0-9_-]*/.exec(rest)
      if (identMatch) {
        var ident = identMatch[0]
        var after = i + ident.length
        while (after < len && /\s/.test(line[after])) after++
        pushToken(out, ident, line[after] === ':' ? 'tok-property' : '')
        i += ident.length
        continue
      }
      pushToken(out, ch, '')
      i++
    }
    return out
  }

  function findHtmlTagEnd(line, from) {
    var quote = null
    for (var i = from; i < line.length; i++) {
      var ch = line[i]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        return i
      }
    }
    return -1
  }

  function tokenizeHtmlTag(tag, out) {
    if (tag.indexOf('<!', 0) === 0 || tag.indexOf('<?', 0) === 0) {
      pushToken(out, tag, 'tok-meta')
      return
    }
    var len = tag.length
    var i = 0
    while (i < len && tag[i] === '<') i++
    if (tag[i] === '/') i++
    pushToken(out, tag.slice(0, i), '')
    var tagMatch = /^[A-Za-z0-9:_-]+/.exec(tag.slice(i))
    if (tagMatch) {
      pushToken(out, tagMatch[0], 'tok-tag')
      i += tagMatch[0].length
    }
    while (i < len) {
      var rest = tag.slice(i)
      var ws = /^\s+/.exec(rest)
      if (ws) {
        pushToken(out, ws[0], '')
        i += ws[0].length
        continue
      }
      if (tag[i] === '/' || tag[i] === '>') {
        pushToken(out, tag.slice(i), '')
        break
      }
      if (tag[i] === '=') {
        pushToken(out, '=', '')
        i++
        continue
      }
      if (tag[i] === '"' || tag[i] === "'") {
        var quote = tag[i]
        var j = i + 1
        while (j < len) {
          if (tag[j] === '\\') {
            j += 2
            continue
          }
          if (tag[j] === quote) {
            j++
            break
          }
          j++
        }
        pushToken(out, tag.slice(i, j), 'tok-string')
        i = j
        continue
      }
      var attrMatch = /^[^\s=/>"']+/.exec(rest)
      if (attrMatch) {
        pushToken(out, attrMatch[0], 'tok-attr')
        i += attrMatch[0].length
        continue
      }
      pushToken(out, tag[i], '')
      i++
    }
  }

  function tokenizeHtmlLine(line, state) {
    var out = []
    var i = 0
    var len = line.length
    while (i < len) {
      if (state.htmlComment) {
        var commentEnd = line.indexOf('-->', i)
        if (commentEnd === -1) {
          pushToken(out, line.slice(i), 'tok-comment')
          return out
        }
        pushToken(out, line.slice(i, commentEnd + 3), 'tok-comment')
        i = commentEnd + 3
        state.htmlComment = false
        continue
      }
      if (line.indexOf('<!--', i) === i) {
        var startEnd = line.indexOf('-->', i + 4)
        if (startEnd === -1) {
          pushToken(out, line.slice(i), 'tok-comment')
          state.htmlComment = true
          return out
        }
        pushToken(out, line.slice(i, startEnd + 3), 'tok-comment')
        i = startEnd + 3
        continue
      }
      if (line[i] === '<') {
        var tagEnd = findHtmlTagEnd(line, i + 1)
        var endIndex = tagEnd === -1 ? len : tagEnd + 1
        tokenizeHtmlTag(line.slice(i, endIndex), out)
        i = endIndex
        continue
      }
      var nextTag = line.indexOf('<', i)
      if (nextTag === -1) nextTag = len
      pushToken(out, line.slice(i, nextTag), '')
      i = nextTag
    }
    return out
  }

  function pushInlineMarkdown(text, out) {
    var re = /(`+)([^`]*?)\1|\[([^\]]*)\]\(([^)]*)\)|\*\*([^*]+)\*\*|__([^_]+)__/g
    var last = 0
    var match
    while ((match = re.exec(text))) {
      if (match.index > last) pushToken(out, text.slice(last, match.index), '')
      var tokenText = match[0]
      var cls = match[1] ? 'tok-string' : match[3] !== undefined ? 'tok-link' : 'tok-type'
      pushToken(out, tokenText, cls)
      last = match.index + tokenText.length
    }
    if (last < text.length) pushToken(out, text.slice(last), '')
  }

  function tokenizeMarkdownLine(line, state) {
    var out = []
    var fence = /^\s*(```+|~~~+)/.exec(line)
    if (state.mdFence) {
      if (fence) {
        state.mdFence = false
        pushToken(out, line, 'tok-meta')
      } else {
        pushToken(out, line, 'tok-string')
      }
      return out
    }
    if (fence) {
      state.mdFence = true
      pushToken(out, line, 'tok-meta')
      return out
    }
    var heading = /^(\s{0,3}#{1,6})(\s+)(.*)$/.exec(line)
    if (heading) {
      pushToken(out, heading[1], 'tok-keyword')
      pushToken(out, heading[2], '')
      pushInlineMarkdown(heading[3], out)
      return out
    }
    var prefix = /^(\s*)([>*+-]|\d+\.)(\s+)/.exec(line)
    if (prefix) {
      pushToken(out, prefix[1], '')
      pushToken(out, prefix[2], 'tok-keyword')
      pushToken(out, prefix[3], '')
      pushInlineMarkdown(line.slice(prefix[0].length), out)
      return out
    }
    pushInlineMarkdown(line, out)
    return out
  }

  function findKeyValueComment(text, commentChars) {
    var quote = null
    for (var i = 0; i < text.length; i++) {
      var ch = text[i]
      if (quote) {
        if (ch === '\\') i++
        else if (ch === quote) quote = null
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        continue
      }
      if (commentChars.indexOf(ch) !== -1 && (i === 0 || /\s/.test(text[i - 1]))) return i
    }
    return -1
  }

  function tokenizeKeyValueValue(text, def, out) {
    var i = 0
    var len = text.length
    while (i < len) {
      var ch = text[i]
      var rest = text.slice(i)
      if (ch === '"' || ch === "'") {
        var j = i + 1
        while (j < len) {
          if (text[j] === '\\') {
            j += 2
            continue
          }
          if (text[j] === ch) {
            j++
            break
          }
          j++
        }
        pushToken(out, text.slice(i, j), 'tok-string')
        i = j
        continue
      }
      if ((ch >= '0' && ch <= '9') || (ch === '-' && text[i + 1] >= '0' && text[i + 1] <= '9')) {
        var numMatch = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest)
        var numText = numMatch ? numMatch[0] : ch
        pushToken(out, numText, 'tok-number')
        i += numText.length
        continue
      }
      var wordMatch = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(rest)
      if (wordMatch) {
        var word = wordMatch[0]
        var lookup = word.toLowerCase()
        if (def.constants && def.constants[lookup]) pushToken(out, word, 'tok-constant')
        else pushToken(out, word, '')
        i += word.length
        continue
      }
      pushToken(out, ch, '')
      i++
    }
  }

  function tokenizeKeyValueLine(line, def, state) {
    var out = []
    var commentAt = findKeyValueComment(line, def.commentChars || '#')
    var code = commentAt === -1 ? line : line.slice(0, commentAt)
    var comment = commentAt === -1 ? '' : line.slice(commentAt)
    if (code.trim() === '' && comment) {
      pushToken(out, line, 'tok-comment')
      return out
    }
    var section = /^(\s*)(\[[^\]]+\])(\s*)$/.exec(code)
    if (section) {
      pushToken(out, section[1], '')
      pushToken(out, section[2], 'tok-keyword')
      pushToken(out, section[3], '')
    } else {
      var kv = /^(\s*)([^:=]+?)(\s*[:=]\s*)(.*)$/.exec(code)
      if (kv) {
        pushToken(out, kv[1], '')
        pushToken(out, kv[2], 'tok-property')
        pushToken(out, kv[3], '')
        tokenizeKeyValueValue(kv[4], def, out)
      } else {
        tokenizeKeyValueValue(code, def, out)
      }
    }
    if (comment) pushToken(out, comment, 'tok-comment')
    return out
  }

  function tokenizeSourceLines(lines, language) {
    var lang = String(language || 'plain')
    var def = LANG_DEFS[lang] || LANG_DEFS.plain
    var state = {}
    var result = []
    for (var i = 0; i < (lines || []).length; i++) {
      var line = String(lines[i] == null ? '' : lines[i])
      var tokens
      if (line === '' || def.family === 'plain') tokens = line ? [{ text: line, cls: '' }] : []
      else if (def.family === 'clike') tokens = tokenizeClikeLine(line, def, state)
      else if (def.family === 'json') tokens = tokenizeJsonLine(line)
      else if (def.family === 'css') tokens = tokenizeCssLine(line, state)
      else if (def.family === 'html') tokens = tokenizeHtmlLine(line, state)
      else if (def.family === 'markdown') tokens = tokenizeMarkdownLine(line, state)
      else if (def.family === 'keyvalue') tokens = tokenizeKeyValueLine(line, def, state)
      else tokens = [{ text: line, cls: '' }]
      var joined = ''
      for (var k = 0; k < tokens.length; k++) joined += tokens[k].text
      if (joined !== line) tokens = line ? [{ text: line, cls: '' }] : []
      result.push(tokens)
    }
    return result
  }
  function splitInlineTokens(line) {
    return String(line).match(/[A-Za-z0-9_$]+|[ \t]+|[^A-Za-z0-9_$\s]/g) || []
  }

  function pushPart(parts, text, changed) {
    if (!text) return
    if (parts.length && parts[parts.length - 1].changed === changed) parts[parts.length - 1].text += text
    else parts.push({ text: text, changed: changed })
  }

  function charPrefixSuffixParts(a, b) {
    var max = Math.min(a.length, b.length)
    var prefix = 0
    while (prefix < max && a[prefix] === b[prefix]) prefix++
    var suffix = 0
    while (suffix < max - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++
    var oldParts = []
    var newParts = []
    if (prefix > 0) {
      pushPart(oldParts, a.slice(0, prefix), false)
      pushPart(newParts, b.slice(0, prefix), false)
    }
    var oldMid = a.slice(prefix, a.length - suffix)
    var newMid = b.slice(prefix, b.length - suffix)
    if (oldMid) pushPart(oldParts, oldMid, true)
    if (newMid) pushPart(newParts, newMid, true)
    if (suffix > 0) {
      pushPart(oldParts, a.slice(a.length - suffix), false)
      pushPart(newParts, b.slice(b.length - suffix), false)
    }
    return { oldParts: oldParts, newParts: newParts }
  }

  function computeInlineDiffParts(oldLine, newLine) {
    var a = String(oldLine == null ? '' : oldLine)
    var b = String(newLine == null ? '' : newLine)
    if (a === b) {
      return {
        oldParts: a ? [{ text: a, changed: false }] : [],
        newParts: b ? [{ text: b, changed: false }] : []
      }
    }
    if (a.length > 2000 || b.length > 2000) return charPrefixSuffixParts(a, b)
    var ta = splitInlineTokens(a)
    var tb = splitInlineTokens(b)
    if (ta.length * tb.length > 60000 || ta.length > 400 || tb.length > 400) {
      return charPrefixSuffixParts(a, b)
    }
    var prefix = 0
    while (prefix < ta.length && prefix < tb.length && ta[prefix] === tb[prefix]) prefix++
    var sa = ta.length
    var sb = tb.length
    while (sa > prefix && sb > prefix && ta[sa - 1] === tb[sb - 1]) {
      sa--
      sb--
    }
    var ma = ta.slice(prefix, sa)
    var mb = tb.slice(prefix, sb)
    var oldParts = []
    var newParts = []
    for (var p = 0; p < prefix; p++) {
      pushPart(oldParts, ta[p], false)
      pushPart(newParts, tb[p], false)
    }
    var n = ma.length
    var m = mb.length
    var width = m + 1
    var dp = new Uint32Array((n + 1) * width)
    for (var i = n - 1; i >= 0; i--) {
      for (var j = m - 1; j >= 0; j--) {
        dp[i * width + j] =
          ma[i] === mb[j]
            ? dp[(i + 1) * width + (j + 1)] + 1
            : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)])
      }
    }
    var x = 0
    var y = 0
    while (x < n && y < m) {
      if (ma[x] === mb[y]) {
        pushPart(oldParts, ma[x], false)
        pushPart(newParts, mb[y], false)
        x++
        y++
      } else if (dp[(x + 1) * width + y] >= dp[x * width + (y + 1)]) {
        pushPart(oldParts, ma[x], true)
        x++
      } else {
        pushPart(newParts, mb[y], true)
        y++
      }
    }
    while (x < n) {
      pushPart(oldParts, ma[x], true)
      x++
    }
    while (y < m) {
      pushPart(newParts, mb[y], true)
      y++
    }
    for (var k = 0; sa + k < ta.length; k++) {
      pushPart(oldParts, ta[sa + k], false)
      pushPart(newParts, tb[sb + k], false)
    }
    return { oldParts: oldParts, newParts: newParts }
  }

  function segmentDiffLine(text, tokens, parts, emphasisClass) {
    var value = String(text == null ? '' : text)
    if (!value) return []
    var syntax = []
    var pos = 0
    if (tokens && tokens.length) {
      for (var t = 0; t < tokens.length; t++) {
        var tokenText = String(tokens[t].text == null ? '' : tokens[t].text)
        if (!tokenText) continue
        syntax.push({ start: pos, end: pos + tokenText.length, cls: tokens[t].cls || '' })
        pos += tokenText.length
      }
    }
    if (pos !== value.length) syntax = [{ start: 0, end: value.length, cls: '' }]
    var emphasis = []
    if (parts && parts.length) {
      pos = 0
      for (var p = 0; p < parts.length; p++) {
        var partText = String(parts[p].text == null ? '' : parts[p].text)
        if (!partText) continue
        if (parts[p].changed) emphasis.push({ start: pos, end: pos + partText.length })
        pos += partText.length
      }
      if (pos !== value.length) emphasis = []
    }
    var bounds = [0, value.length]
    for (var s = 0; s < syntax.length; s++) {
      bounds.push(syntax[s].start)
      bounds.push(syntax[s].end)
    }
    for (var e = 0; e < emphasis.length; e++) {
      bounds.push(emphasis[e].start)
      bounds.push(emphasis[e].end)
    }
    bounds.sort(function (a, b) {
      return a - b
    })
    var segments = []
    for (var bi = 0; bi + 1 < bounds.length; bi++) {
      var start = bounds[bi]
      var end = bounds[bi + 1]
      if (end <= start) continue
      var cls = ''
      for (var si = 0; si < syntax.length; si++) {
        if (syntax[si].start <= start && syntax[si].end >= end) {
          cls = syntax[si].cls || ''
          break
        }
      }
      var changed = false
      for (var ei = 0; ei < emphasis.length; ei++) {
        if (emphasis[ei].start <= start && emphasis[ei].end >= end) {
          changed = true
          break
        }
      }
      var combined = (cls + (changed && emphasisClass ? ' ' + emphasisClass : '')).trim()
      var chunk = value.slice(start, end)
      if (segments.length && segments[segments.length - 1].cls === combined) {
        segments[segments.length - 1].text += chunk
      } else {
        segments.push({ text: chunk, cls: combined })
      }
    }
    return segments
  }

  function computeSourceLineOps(oldLines, newLines) {
    var n = oldLines.length
    var m = newLines.length
    var prefix = 0
    while (prefix < n && prefix < m && oldLines[prefix] === newLines[prefix]) prefix++
    var suffix = 0
    while (
      suffix < n - prefix &&
      suffix < m - prefix &&
      oldLines[n - 1 - suffix] === newLines[m - 1 - suffix]
    ) {
      suffix++
    }
    var midA = oldLines.slice(prefix, n - suffix)
    var midB = newLines.slice(prefix, m - suffix)
    var midOps = []
    if (midA.length && midB.length) {
      if (midA.length * midB.length <= 4000000) {
        var na = midA.length
        var nb = midB.length
        var width = nb + 1
        var dp = new Uint32Array((na + 1) * width)
        for (var i = na - 1; i >= 0; i--) {
          for (var j = nb - 1; j >= 0; j--) {
            dp[i * width + j] =
              midA[i] === midB[j]
                ? dp[(i + 1) * width + (j + 1)] + 1
                : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)])
          }
        }
        var x = 0
        var y = 0
        while (x < na && y < nb) {
          if (midA[x] === midB[y]) {
            midOps.push({ type: 'equal', text: midA[x] })
            x++
            y++
          } else if (dp[(x + 1) * width + y] >= dp[x * width + (y + 1)]) {
            midOps.push({ type: 'del', text: midA[x] })
            x++
          } else {
            midOps.push({ type: 'add', text: midB[y] })
            y++
          }
        }
        while (x < na) midOps.push({ type: 'del', text: midA[x++] })
        while (y < nb) midOps.push({ type: 'add', text: midB[y++] })
      } else {
        for (var oi = 0; oi < midA.length; oi++) midOps.push({ type: 'del', text: midA[oi] })
        for (var ni = 0; ni < midB.length; ni++) midOps.push({ type: 'add', text: midB[ni] })
      }
    } else {
      for (var da = 0; da < midA.length; da++) midOps.push({ type: 'del', text: midA[da] })
      for (var ad = 0; ad < midB.length; ad++) midOps.push({ type: 'add', text: midB[ad] })
    }
    var ops = []
    for (var pi = 0; pi < prefix; pi++) ops.push({ type: 'equal', text: oldLines[pi] })
    for (var mi = 0; mi < midOps.length; mi++) ops.push(midOps[mi])
    for (var si = 0; si < suffix; si++) ops.push({ type: 'equal', text: oldLines[n - suffix + si] })
    var oldLine = 1
    var newLine = 1
    for (var oi2 = 0; oi2 < ops.length; oi2++) {
      var op = ops[oi2]
      if (op.type === 'equal') {
        op.oldLine = oldLine++
        op.newLine = newLine++
      } else if (op.type === 'del') {
        op.oldLine = oldLine++
      } else {
        op.newLine = newLine++
      }
    }
    return ops
  }

  function trimSourceRows(rows, maxRows) {
    if (rows.length <= maxRows) return { rows: rows, truncated: false, total: rows.length }
    var first = -1
    var last = -1
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].changeIndex !== null && rows[i].changeIndex !== undefined) {
        if (first === -1) first = i
        last = i
      }
    }
    var start
    var end
    if (first === -1) {
      start = 0
      end = maxRows
    } else {
      var span = last - first + 1
      if (span <= maxRows) {
        var extra = maxRows - span
        start = Math.max(0, first - Math.floor(extra / 2))
        end = Math.min(rows.length, start + maxRows)
        if (end - start < maxRows) start = Math.max(0, end - maxRows)
      } else {
        start = Math.max(0, first - Math.min(20, Math.floor(maxRows / 4)))
        end = Math.min(rows.length, start + maxRows)
      }
    }
    return { rows: rows.slice(start, end), truncated: true, total: rows.length }
  }

  function buildSourceDiff(oldText, newText, options) {
    options = options || {}
    var maxRows = options.maxRows > 0 ? Math.floor(options.maxRows) : 4000
    var oldLines = splitDiffLines(oldText)
    var newLines = splitDiffLines(newText)
    var ops = computeSourceLineOps(oldLines, newLines)
    var inlineRows = []
    var splitRows = []
    var changes = []
    var additions = 0
    var deletions = 0
    var index = 0
    while (index < ops.length) {
      if (ops[index].type === 'equal') {
        var equalOp = ops[index]
        inlineRows.push({
          type: 'equal',
          oldLine: equalOp.oldLine,
          newLine: equalOp.newLine,
          text: equalOp.text,
          parts: null,
          changeIndex: null
        })
        splitRows.push({
          type: 'equal',
          changeIndex: null,
          left: { type: 'equal', text: equalOp.text, line: equalOp.oldLine, parts: null },
          right: { type: 'equal', text: equalOp.text, line: equalOp.newLine, parts: null }
        })
        index++
        continue
      }
      var block = []
      while (index < ops.length && ops[index].type !== 'equal') {
        block.push(ops[index])
        index++
      }
      var dels = []
      var adds = []
      for (var bi = 0; bi < block.length; bi++) {
        if (block[bi].type === 'del') dels.push(block[bi])
        else adds.push(block[bi])
      }
      additions += adds.length
      deletions += dels.length
      var changeIndex = changes.length
      var inlineStart = inlineRows.length
      var splitStart = splitRows.length
      var delParts = []
      var addParts = []
      var pairCount = Math.min(dels.length, adds.length)
      for (var pi2 = 0; pi2 < pairCount; pi2++) {
        var parts = computeInlineDiffParts(dels[pi2].text, adds[pi2].text)
        delParts.push(parts.oldParts)
        addParts.push(parts.newParts)
      }
      for (var di = 0; di < dels.length; di++) {
        inlineRows.push({
          type: 'del',
          oldLine: dels[di].oldLine,
          newLine: null,
          text: dels[di].text,
          parts: di < pairCount ? delParts[di] : null,
          changeIndex: changeIndex
        })
      }
      for (var ai = 0; ai < adds.length; ai++) {
        inlineRows.push({
          type: 'add',
          oldLine: null,
          newLine: adds[ai].newLine,
          text: adds[ai].text,
          parts: ai < pairCount ? addParts[ai] : null,
          changeIndex: changeIndex
        })
      }
      var rowCount = Math.max(dels.length, adds.length)
      for (var ri = 0; ri < rowCount; ri++) {
        var left = dels[ri]
          ? {
              type: 'del',
              text: dels[ri].text,
              line: dels[ri].oldLine,
              parts: ri < pairCount ? delParts[ri] : null
            }
          : { type: 'empty', text: '', line: null, parts: null }
        var right = adds[ri]
          ? {
              type: 'add',
              text: adds[ri].text,
              line: adds[ri].newLine,
              parts: ri < pairCount ? addParts[ri] : null
            }
          : { type: 'empty', text: '', line: null, parts: null }
        splitRows.push({ type: 'change', changeIndex: changeIndex, left: left, right: right })
      }
      changes.push({
        index: changeIndex,
        inlineStart: inlineStart,
        inlineEnd: inlineRows.length - 1,
        splitStart: splitStart,
        splitEnd: splitRows.length - 1,
        oldStart: dels.length ? dels[0].oldLine : null,
        oldEnd: dels.length ? dels[dels.length - 1].oldLine : null,
        newStart: adds.length ? adds[0].newLine : null,
        newEnd: adds.length ? adds[adds.length - 1].newLine : null,
        additions: adds.length,
        deletions: dels.length
      })
    }
    var inlineTrim = trimSourceRows(inlineRows, maxRows)
    var splitTrim = trimSourceRows(splitRows, maxRows)
    var visibleChanges = {}
    for (var ii = 0; ii < inlineTrim.rows.length; ii++) {
      var inlineRow = inlineTrim.rows[ii]
      if (inlineRow.changeIndex !== null && inlineRow.changeIndex !== undefined) {
        visibleChanges[inlineRow.changeIndex] = true
      }
    }
    for (var sj = 0; sj < splitTrim.rows.length; sj++) {
      var splitRow = splitTrim.rows[sj]
      if (splitRow.changeIndex !== null && splitRow.changeIndex !== undefined) {
        visibleChanges[splitRow.changeIndex] = true
      }
    }
    var visible = []
    for (var ci = 0; ci < changes.length; ci++) {
      if (visibleChanges[changes[ci].index]) visible.push(changes[ci])
    }
    return {
      inlineRows: inlineTrim.rows,
      splitRows: splitTrim.rows,
      changes: visible,
      stats: { additions: additions, deletions: deletions, changes: changes.length },
      truncated: inlineTrim.truncated || splitTrim.truncated,
      totalRows: Math.max(inlineTrim.total, splitTrim.total)
    }
  }
  function refVisible(ref, showRemote) {
    if (ref.type !== 'remote') return true
    return showRemote !== false
  }

  function reachableHashes(commits, roots) {
    var byHash = new Map()
    ;(commits || []).forEach(function (commit) {
      byHash.set(commit.hash, commit)
    })
    var seen = new Set()
    var stack = []
    ;(roots || []).forEach(function (root) {
      if (!seen.has(root)) {
        seen.add(root)
        stack.push(root)
      }
    })
    while (stack.length) {
      var hash = stack.pop()
      var commit = byHash.get(hash)
      if (!commit) continue
      ;(commit.parents || []).forEach(function (parent) {
        if (!seen.has(parent)) {
          seen.add(parent)
          stack.push(parent)
        }
      })
    }
    return seen
  }

  function filterCommitsByBranches(commits, config, showRemote) {
    var list = commits || []
    var cfg = config || { mode: 'all' }
    if (!cfg.mode || cfg.mode === 'all') return list.slice()
    var roots = []
    list.forEach(function (commit) {
      ;(commit.refs || []).forEach(function (ref) {
        if (!refVisible(ref, showRemote)) return
        var match = false
        if (cfg.mode === 'glob') match = matchBranchGlob(ref.name, cfg.patterns || [])
        else if (cfg.mode === 'selected') match = (cfg.selected || []).indexOf(ref.name) !== -1
        if (match) roots.push(commit.hash)
      })
    })
    if (roots.length === 0) return []
    var reachable = reachableHashes(list, roots)
    return list.filter(function (commit) {
      return reachable.has(commit.hash)
    })
  }

  var DEFAULT_COLUMNS = [
    { key: 'desc', label: 'Description', width: null, min: 120, max: 2000, hideable: false },
    { key: 'date', label: 'Date', width: 150, min: 90, max: 600, hideable: true },
    { key: 'author', label: 'Author', width: 90, min: 60, max: 600, hideable: true },
    { key: 'commit', label: 'Commit', width: 86, min: 60, max: 600, hideable: true }
  ]

  function defaultColumnState() {
    var state = { widths: {}, hidden: {} }
    DEFAULT_COLUMNS.forEach(function (col) {
      if (col.width !== null) state.widths[col.key] = col.width
      state.hidden[col.key] = false
    })
    return state
  }

  function clampColumnWidth(key, width) {
    var def = DEFAULT_COLUMNS.filter(function (c) {
      return c.key === key
    })[0]
    var min = def ? def.min : 60
    var max = def ? def.max : 600
    var n = Number(width)
    if (!isFinite(n)) n = def && def.width !== null ? def.width : min
    return Math.max(min, Math.min(max, Math.round(n)))
  }

  function normalizeColumnState(raw) {
    var state = defaultColumnState()
    if (!raw || typeof raw !== 'object') return state
    if (raw.widths && typeof raw.widths === 'object') {
      Object.keys(raw.widths).forEach(function (key) {
        var def = DEFAULT_COLUMNS.filter(function (c) {
          return c.key === key && c.key !== 'graph'
        })[0]
        if (def) state.widths[key] = clampColumnWidth(key, raw.widths[key])
      })
    }
    if (raw.hidden && typeof raw.hidden === 'object') {
      Object.keys(raw.hidden).forEach(function (key) {
        var def = DEFAULT_COLUMNS.filter(function (c) {
          return c.key === key
        })[0]
        if (def && def.hideable) state.hidden[key] = Boolean(raw.hidden[key])
      })
    }
    return state
  }

  function nextColumnWidth(start, delta, key) {
    return clampColumnWidth(key, start + delta)
  }

  function pruneReviewState(state, now, maxAgeDays) {
    var maxAge = (maxAgeDays === undefined ? 90 : maxAgeDays) * 24 * 60 * 60 * 1000
    var out = {}
    if (!state || typeof state !== 'object') return out
    Object.keys(state).forEach(function (path) {
      var ts = Number(state[path])
      if (isFinite(ts) && now - ts <= maxAge) out[path] = ts
    })
    return out
  }

  function remapPaletteColor(color, palette) {
    if (!palette || !palette.length) return color
    var idx = DEFAULT_PALETTE.indexOf(String(color || '').toLowerCase())
    if (idx === -1) return color
    return palette[idx % palette.length] || color
  }

  function linkifyIssues(text, config) {
    var value = String(text || '')
    if (!config || !config.enabled) return [{ type: 'text', text: value }]
    var template = config.template || ''
    if (template.indexOf('{issue}') === -1) return [{ type: 'text', text: value }]
    var parts = []
    var re = /(^|[^\w])#(\d+)\b/g
    var last = 0
    var m
    while ((m = re.exec(value)) !== null) {
      var start = m.index + (m[1] ? m[1].length : 0)
      if (start > last) parts.push({ type: 'text', text: value.slice(last, start) })
      var issue = m[2]
      parts.push({
        type: 'link',
        text: '#' + issue,
        url: template.split('{issue}').join(issue)
      })
      last = start + m[0].length - (m[1] ? m[1].length : 0)
    }
    if (last < value.length) parts.push({ type: 'text', text: value.slice(last) })
    return parts.length ? parts : [{ type: 'text', text: value }]
  }

  function buildPrUrl(config, branch, baseBranch) {
    if (!config || !config.enabled) return null
    var template = config.template || ''
    if (!template) return null
    return template
      .split('{branch}')
      .join(encodeURIComponent(branch || ''))
      .split('{base}')
      .join(encodeURIComponent(baseBranch || 'main'))
  }

  function installPopupDismiss(options) {
    var isOpen = options && options.isOpen
    var close = options && options.close
    var selector = (options && options.layerSelector) || '.overlay-layer, .menu, .branches-panel'
    if (typeof isOpen !== 'function' || typeof close !== 'function') {
      return function () {}
    }
    var host = typeof window !== 'undefined' ? window : null
    var doc = typeof document !== 'undefined' ? document : null
    if (!host || !doc) return function () {}
    function dismiss() {
      if (isOpen()) close()
    }
    function onBlur() {
      dismiss()
    }
    function onPageHide() {
      dismiss()
    }
    function onVisibilityChange() {
      if (doc.hidden) dismiss()
    }
    function onFocusOut(event) {
      if (event && event.relatedTarget) return
      host.setTimeout(function () {
        if (!isOpen()) return
        var active = doc.activeElement
        if (active && active.closest && active.closest(selector)) return
        if (typeof doc.hasFocus === 'function' && doc.hasFocus()) return
        dismiss()
      }, 0)
    }
    function onMouseDown(event) {
      if (!isOpen()) return
      var target = event && event.target
      if (target && target.closest && target.closest(selector)) return
      dismiss()
    }
    host.addEventListener('blur', onBlur)
    host.addEventListener('pagehide', onPageHide)
    doc.addEventListener('visibilitychange', onVisibilityChange)
    doc.addEventListener('focusout', onFocusOut)
    doc.addEventListener('mousedown', onMouseDown, true)
    return dismiss
  }

  return {
    MONTHS: MONTHS,
    DEFAULT_PALETTE: DEFAULT_PALETTE,
    EMOJI: EMOJI,
    DEFAULT_COLUMNS: DEFAULT_COLUMNS,
    pad2: pad2,
    formatDate: formatDate,
    validateRefName: validateRefName,
    emojify: emojify,
    commitTypePrefix: commitTypePrefix,
    statusLabel: statusLabel,
    statusBadge: statusBadge,
    splitChanges: splitChanges,
    buildFileTree: buildFileTree,
    parsePatchSections: parsePatchSections,
    parseDiffLines: parseDiffLines,
    escapeRegExp: escapeRegExp,
    findMatches: findMatches,
    commitSearchFields: commitSearchFields,
    commitMatches: commitMatches,
    menuPosition: menuPosition,
    foldRefs: foldRefs,
    globToRegExp: globToRegExp,
    matchBranchGlob: matchBranchGlob,
    splitDiffLines: splitDiffLines,
    computeLineDiff: computeLineDiff,
    buildSideBySide: buildSideBySide,
    buildSourceDiff: buildSourceDiff,
    computeInlineDiffParts: computeInlineDiffParts,
    segmentDiffLine: segmentDiffLine,
    detectLanguage: detectLanguage,
    tokenizeSourceLines: tokenizeSourceLines,
    refVisible: refVisible,
    reachableHashes: reachableHashes,
    filterCommitsByBranches: filterCommitsByBranches,
    defaultColumnState: defaultColumnState,
    clampColumnWidth: clampColumnWidth,
    normalizeColumnState: normalizeColumnState,
    nextColumnWidth: nextColumnWidth,
    pruneReviewState: pruneReviewState,
    remapPaletteColor: remapPaletteColor,
    linkifyIssues: linkifyIssues,
    buildPrUrl: buildPrUrl,
    installPopupDismiss: installPopupDismiss
  }
})
