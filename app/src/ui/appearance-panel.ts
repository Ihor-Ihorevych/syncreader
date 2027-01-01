import { colorsOf, FONTS, THEMES, type Appearance } from '../appearance.ts'
import { h } from './dom.ts'

/** The settings beside the page. Every change shows at once. */
export function appearancePanel(a: Appearance, type: 'flow' | 'pages', onChange: (change: Partial<Appearance>) => void, onClose: () => void) {
  const slider = (label: string, key: 'size' | 'lineHeight' | 'margins', min: number, max: number, step: number, show: (v: number) => string) => {
    const value = h('output', {}, show(a[key]))
    const input = h('input', { id: `setting-${key}`, type: 'range', min, max, step, value: a[key], onInput: () => {
      value.textContent = show(input.valueAsNumber)
      onChange({ [key]: input.valueAsNumber })
    } })
    return h('div', { className: 'setting' }, h('label', { htmlFor: input.id }, label), value, input)
  }
  const choice = <T extends string | number>(label: string, name: string, options: [T, string][], value: T, pick: (value: T) => void) =>
    h('fieldset', { className: 'choice' }, h('legend', {}, label), options.map(([option, text]) =>
      h('label', {}, h('input', { type: 'radio', name, checked: option === value, onChange: () => pick(option) }), h('span', {}, text))))
  const toggle = (label: string, key: 'justify' | 'twoColumns' | 'pageInvert') => {
    const input = h('input', { type: 'checkbox', checked: a[key], onChange: () => onChange({ [key]: input.checked }) })
    return h('label', { className: 'toggle' }, input, h('span', {}, label))
  }
  const color = (label: string, key: 'customBg' | 'customFg') => {
    const input = h('input', { type: 'color', value: a[key], onInput: () => onChange({ [key]: input.value }) })
    return h('label', { className: 'color' }, input, h('span', {}, label))
  }

  const customColors = h('div', { className: 'colors', hidden: a.theme !== 'custom' },
    color('Background', 'customBg'), type === 'flow' && color('Text', 'customFg'))
  const themes = h('fieldset', { className: 'themes' }, h('legend', {}, 'Colours'),
    [...Object.entries(THEMES), ['custom', { name: 'Your own', ...colorsOf({ ...a, theme: 'custom' }) }] as const].map(([key, theme]) =>
      h('label', { style: `--bg: ${theme.bg}; --fg: ${theme.fg}` },
        h('input', { type: 'radio', name: 'theme', checked: key === a.theme, onChange: () => {
          customColors.hidden = key !== 'custom'
          onChange({ theme: key as Appearance['theme'] })
        } }),
        h('span', { className: 'swatch', 'aria-hidden': 'true' }, 'Аа'), h('span', {}, theme.name))))

  const font = h('select', { onChange: () => onChange({ font: font.value as Appearance['font'] }) },
    Object.entries(FONTS).map(([value, { name }]) => h('option', { value, selected: value === a.font }, name)))

  return h('aside', { className: 'panel appearance', 'aria-label': 'Appearance' },
    h('header', {}, h('h2', {}, 'Appearance'), h('button', { className: 'button quiet', onClick: onClose }, 'Done')),
    themes, customColors,
    ...type === 'flow' ? [
      h('label', { className: 'setting' }, h('span', {}, 'Font'), font),
      slider('Text size', 'size', 12, 40, 1, String),
      slider('Line spacing', 'lineHeight', 1.1, 2.2, 0.1, v => v.toFixed(1)),
      slider('Margins', 'margins', 0, 4, 1, v => ['Narrowest', 'Narrow', 'Medium', 'Wide', 'Widest'][v]),
      choice('Move through the book by', 'flow', [['pages', 'Turning pages'], ['scroll', 'Scrolling']], a.flow, flow => onChange({ flow })),
      toggle('Two pages side by side when there is room', 'twoColumns'),
      toggle('Even right edge', 'justify'),
    ] : [
      choice<Appearance['pageZoom']>('Show', 'zoom', [['page', 'Whole page'], ['width', 'Full width'], [1.5, '150%'], [2, '200%']], a.pageZoom, pageZoom => onChange({ pageZoom })),
      toggle('Invert page colours', 'pageInvert'),
    ])
}
