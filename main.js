const { Plugin, TFile, getAllTags, moment } = require('obsidian');

// Разбор запроса группы. Возвращает функцию (file, cache) => boolean или null, если не поддерживается.
function compile(query) {
  const tokens = query.match(/-?(?:\w+:)?"[^"]*"|-?\[[^\]]*\]|\S+/g) || [];
  const alternatives = [[]];
  for (const raw of tokens) {
    if (raw === 'OR') { alternatives.push([]); continue; }
    if (raw === 'AND') continue;
    const neg = raw.startsWith('-');
    const test = term(neg ? raw.slice(1) : raw);
    if (!test) return null;
    alternatives[alternatives.length - 1].push(neg ? (f, c) => !test(f, c) : test);
  }
  if (alternatives.some(a => !a.length)) return null;
  return (f, c) => alternatives.some(a => a.every(t => t(f, c)));
}

function term(s) {
  const unquote = v => v.replace(/^"|"$/g, '').toLowerCase();
  if (/^[(/]|\)$/.test(s)) return null; // скобки и regex

  const prop = s.match(/^\[([^:\]]+)(?::(.*))?\]$/);
  if (prop) {
    const key = unquote(prop[1].trim());
    const value = prop[2] === undefined ? null : unquote(prop[2].trim());
    return (f, c) => Object.entries(c?.frontmatter || {}).some(([k, v]) =>
      k.toLowerCase() === key &&
      (value === null || [].concat(v).some(x => String(x).toLowerCase().includes(value))));
  }

  const [, op, rest] = s.match(/^(?:(\w+):)?(.*)$/);
  const v = unquote(rest);
  if (!v) return null;
  if (op === 'tag') {
    const tag = '#' + v.replace(/^#/, '');
    return (f, c) => ((c && getAllTags(c)) || []).some(t => {
      t = t.toLowerCase();
      return t === tag || t.startsWith(tag + '/');
    });
  }
  if (op === 'path') return f => f.path.toLowerCase().includes(v);
  if (op === 'file') return f => f.name.toLowerCase().includes(v);
  if (op) return null; // content:, line:, section: и т.п.
  return f => f.path.toLowerCase().includes(v); // простое слово: только по пути
}

module.exports = class GraphPieNodes extends Plugin {
  onload() {
    this.cache = new Map();   // путь файла -> массив цветов
    this.signature = '';
    this.groups = [];
    this.pies = new Set();

    this.registerEvent(this.app.metadataCache.on('changed', f => this.cache.delete(f.path)));
    this.registerEvent(this.app.vault.on('rename', () => this.cache.clear()));
    this.registerEvent(this.app.vault.on('delete', () => this.cache.clear()));
    this.registerInterval(window.setInterval(() => this.paint(), 500));
  }

  onunload() {
    for (const pie of this.pies) this.drop(pie);
  }

  drop(pie) {
    if (!pie.destroyed) {
      pie.parent?.removeChild(pie);
      pie.destroy();
    }
    this.pies.delete(pie);
  }

  colorGroups(view) {
    return (view.dataEngine || view.engine)?.options?.colorGroups
      || this.app.internalPlugins.getPluginById('graph')?.instance?.options?.colorGroups
      || [];
  }

  colorsFor(file) {
    let colors = this.cache.get(file.path);
    if (!colors) {
      const meta = this.app.metadataCache.getFileCache(file);
      colors = [...new Set(this.groups.filter(g => g.match(file, meta)).map(g => g.rgb))];
      this.cache.set(file.path, colors);
    }
    return colors;
  }

  paint() {
    // уничтоженные узлы убираем из учёта
    for (const pie of this.pies) if (pie.destroyed || !pie.parent) this.drop(pie);

    const leaves = [
      ...this.app.workspace.getLeavesOfType('graph'),
      ...this.app.workspace.getLeavesOfType('localgraph'),
    ];
    for (const { view } of leaves) {
      const renderer = view.renderer;
      if (!renderer?.nodes) continue;

      const raw = this.colorGroups(view);
      const signature = JSON.stringify(raw);
      if (signature !== this.signature) {
        this.signature = signature;
        this.cache.clear();
        this.groups = [];
        for (const g of raw) {
          if (!g.query?.trim()) continue;
          const match = compile(g.query.trim());
          if (match) this.groups.push({ match, rgb: g.color.rgb });
          else console.warn(moment.locale().startsWith('ru')
            ? 'Graph Pie Nodes: запрос не поддерживается:'
            : 'Graph Pie Nodes: unsupported query:', g.query);
        }
      }

      let changed = false;
      for (const node of renderer.nodes) {
        const circle = node.circle;
        if (!circle) continue;
        const file = this.app.vault.getAbstractFileByPath(node.id);
        const colors = file instanceof TFile ? this.colorsFor(file) : [];
        const key = colors.length > 1 ? colors.join(',') : '';
        const old = node.pie && !node.pie.destroyed && node.pie.parent === circle ? node.pie : null;
        if ((old ? old.key : '') === key) continue;

        if (old) { this.drop(old); node.pie = null; changed = true; }
        if (!key) continue;

        const bounds = circle.getLocalBounds();
        if (!bounds.width) continue;
        const r = bounds.width / 2;
        const x = bounds.x + r, y = bounds.y + bounds.height / 2;

        const pie = new circle.constructor(); // PIXI.Graphics из самого Obsidian
        const step = (Math.PI * 2) / colors.length;
        colors.forEach((rgb, i) => {
          const start = -Math.PI / 2 + i * step;
          pie.beginFill(rgb);
          pie.moveTo(x, y);
          pie.arc(x, y, r, start, start + step);
          pie.lineTo(x, y);
          pie.endFill();
        });
        pie.key = key;
        circle.addChild(pie);
        node.pie = pie;
        this.pies.add(pie);
        changed = true;
      }
      if (changed) renderer.changed?.();
    }
  }
};
