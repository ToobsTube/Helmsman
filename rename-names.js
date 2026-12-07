// Name shortener for the paste (used by build.js; Toobs 1124: a server lost
// the 192k-char script from seats, the 174k one stayed).
// - Every local variable / parameter gets the shortest name not used by a
//   local still in scope and not used as a global (nothing shadowed).
// - opts.globals: our own CamelCase globals are shortened in every handler
//   alike. Kept: opts.keep (parameters), lowercase globals (DU's libraries
//   read core/system/...), and anything we never assign.
// Table fields and strings are never touched; everything else in the text
// (newlines too, so error line numbers stay right) is left as it was.
module.exports = function renameLocals(lp, codes, opts) {
  const KW = new Set('and break do else elseif end false for function goto if in local nil not or repeat return then true until while self'.split(' '));

  const AL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const nameAt = (k) => { let s = ''; k++; while (k > 0) { k--; s = AL[k % 52] + s; k = Math.floor(k / 52); } return s; };
  const asts = codes.map(c => lp.parse(c, { ranges: true, luaVersion: '5.3' }));

  // Walk: cb.decl(id) declares a local, cb.ref(id) resolves a use.
  function walk(ast, cb, onAssign) {
    const block = (stmts) => { cb.push(); stmts.forEach(st); cb.pop(); };
    const fn = (n) => {
      cb.push();
      for (const p of n.parameters) if (p.type === 'Identifier') cb.decl(p);
      n.body.forEach(st);
      cb.pop();
    };
    function ex(n) {
      if (!n) return;
      switch (n.type) {
        case 'Identifier': cb.ref(n); break;
        case 'MemberExpression': ex(n.base); break;
        case 'IndexExpression': ex(n.base); ex(n.index); break;
        case 'CallExpression': ex(n.base); n.arguments.forEach(ex); break;
        case 'TableCallExpression': ex(n.base); ex(n.arguments); break;
        case 'StringCallExpression': ex(n.base); ex(n.argument); break;
        case 'FunctionDeclaration': fn(n); break;
        case 'TableConstructorExpression':
          for (const f of n.fields) {
            if (f.type === 'TableKey') { ex(f.key); ex(f.value); } else ex(f.value);
          }
          break;
        case 'BinaryExpression': case 'LogicalExpression': ex(n.left); ex(n.right); break;
        case 'UnaryExpression': ex(n.argument); break;
        case 'StringLiteral': case 'NumericLiteral': case 'BooleanLiteral':
        case 'NilLiteral': case 'VarargLiteral': break;
        default: throw new Error('rename: unknown expression ' + n.type);
      }
    }
    function st(n) {
      switch (n.type) {
        case 'LocalStatement': n.init.forEach(ex); n.variables.forEach(cb.decl); break;
        case 'AssignmentStatement': n.variables.forEach(v => { if (onAssign && v.type === 'Identifier') onAssign(v); ex(v); }); n.init.forEach(ex); break;
        case 'CallStatement': ex(n.expression); break;
        case 'FunctionDeclaration':
          if (n.isLocal) { cb.decl(n.identifier); fn(n); }
          else { if (n.identifier) { if (onAssign && n.identifier.type === 'Identifier') onAssign(n.identifier); ex(n.identifier); } fn(n); }
          break;
        case 'IfStatement': for (const c of n.clauses) { if (c.condition) ex(c.condition); block(c.body); } break;
        case 'WhileStatement': ex(n.condition); block(n.body); break;
        case 'DoStatement': block(n.body); break;
        case 'RepeatStatement': cb.push(); n.body.forEach(st); ex(n.condition); cb.pop(); break;
        case 'ForNumericStatement':
          ex(n.start); ex(n.end); ex(n.step);
          cb.push(); cb.decl(n.variable); n.body.forEach(st); cb.pop(); break;
        case 'ForGenericStatement':
          n.iterators.forEach(ex);
          cb.push(); n.variables.forEach(cb.decl); n.body.forEach(st); cb.pop(); break;
        case 'ReturnStatement': n.arguments.forEach(ex); break;
        case 'BreakStatement': case 'GotoStatement': case 'LabelStatement': break;
        default: throw new Error('rename: unknown statement ' + n.type);
      }
    }
    block(ast.body);
  }

  // Pass 0 (opts.globals): shorten our own CamelCase globals, the same in
  // every handler. Kept: parameters (keep), lowercase names (DU's libraries
  // read globals like core/system), and anything never assigned by us.
  let gCount = 0;
  if (opts && opts.globals) {
    const assigned = new Set(), all = new Set();
    let lastA = null;
    const refs = asts.map(() => []);
    asts.forEach((ast, hi) => {
      const stack = [];
      walk(ast, {
        push: () => stack.push(new Set()), pop: () => stack.pop(),
        decl: (id) => { stack[stack.length - 1].add(id.name); all.add(id.name); },
        ref: (id) => {
          all.add(id.name);
          for (let i = stack.length - 1; i >= 0; i--) if (stack[i].has(id.name)) return;
          refs[hi].push(id);
          if (id === lastA) assigned.add(id.name);
        },
      }, (id) => { lastA = id; });
    });
    const keep = new Set(opts.keep || []);
    const pick = [...assigned].filter(n => /^[A-Z]/.test(n) && !keep.has(n));
    // most-used first → shortest names
    const uses = {};
    refs.flat().forEach(id => { uses[id.name] = (uses[id.name] || 0) + 1; });
    pick.sort((a, b) => (uses[b] || 0) * b.length - (uses[a] || 0) * a.length);
    const map = new Map();
    let k = 0;
    for (const n of pick) {
      let nm;
      do { nm = nameAt(k++); } while (all.has(nm) || KW.has(nm));
      if (nm.length < n.length) map.set(n, nm);
    }
    codes = codes.map((c, hi) => {
      const reps = refs[hi].filter(id => map.has(id.name)).sort((a, b) => b.range[0] - a.range[0]);
      for (const id of reps) c = c.slice(0, id.range[0]) + map.get(id.name) + c.slice(id.range[1]);
      gCount += reps.length;
      return c;
    });
    for (let i = 0; i < asts.length; i++) asts[i] = lp.parse(codes[i], { ranges: true, luaVersion: '5.3' });
  }

  // Pass 1: every name used as a global anywhere (never reused as a new name).
  const globals = new Set();
  for (const ast of asts) {
    const stack = [];
    walk(ast, {
      push: () => stack.push(new Map()), pop: () => stack.pop(),
      decl: (id) => stack[stack.length - 1].set(id.name, true),
      ref: (id) => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].has(id.name)) return; globals.add(id.name); },
    });
  }

  // Pass 2: give each local the shortest name not used by any local still
  // visible and not a global (so nothing is shadowed or captured).
  let count = 0;
  const out = asts.map((ast, hi) => {
    const stack = [], reps = [];
    const visible = () => { const s = new Set(); for (const m of stack) for (const v of m.values()) s.add(v); return s; };
    walk(ast, {
      push: () => stack.push(new Map()), pop: () => stack.pop(),
      decl: (id) => {
        const used = visible();
        let k = 0, nm;
        for (;; k++) { nm = nameAt(k); if (!used.has(nm) && !globals.has(nm) && !KW.has(nm)) break; }
        stack[stack.length - 1].set(id.name, nm);
        reps.push([id.range[0], id.range[1], nm]); count++;
      },
      ref: (id) => {
        for (let i = stack.length - 1; i >= 0; i--) {
          const nm = stack[i].get(id.name);
          if (nm !== undefined) { reps.push([id.range[0], id.range[1], nm]); return; }
        }
      },
    });
    let code = codes[hi];
    reps.sort((a, b) => b[0] - a[0]);
    for (const [s, e, nm] of reps) code = code.slice(0, s) + nm + code.slice(e);
    return code;
  });
  return { codes: out, count, gCount };
};
