/**
 * An island's props as its adapter gets them. `<.xenia>` renders them as
 * one `data-xenia-props` object; a declared tag (`use Xenia.Components`)
 * as one `data-xenia-prop-<name>` attribute per prop, so LiveView sends
 * only the props that changed. Xenia's core merges both, and so does this.
 */
export const islandProps = (page, selector) =>
  page.$eval(selector, (el) => {
    const props = JSON.parse(el.getAttribute("data-xenia-props") ?? "{}")
    for (const { name, value } of el.attributes) {
      if (name.startsWith("data-xenia-prop-")) props[name.slice("data-xenia-prop-".length)] = JSON.parse(value)
    }
    return props
  })
