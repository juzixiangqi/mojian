/**
 * Placeholder：空章节时在第一个空段落上显示提示语。
 * 通过节点装饰打上 is-empty 与 data-placeholder，样式在 styles/editor.css。
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface PlaceholderOptions {
  placeholder: string
}

export const Placeholder = Extension.create<PlaceholderOptions>({
  name: 'placeholder',

  addOptions() {
    return { placeholder: '' }
  },

  addProseMirrorPlugins() {
    const { placeholder } = this.options

    return [
      new Plugin({
        key: new PluginKey('placeholder'),
        props: {
          decorations: ({ doc }) => {
            const first = doc.firstChild
            if (!first || doc.childCount !== 1 || !first.isTextblock || first.content.size > 0) {
              return DecorationSet.empty
            }
            return DecorationSet.create(doc, [
              Decoration.node(0, first.nodeSize, { class: 'is-empty', 'data-placeholder': placeholder }),
            ])
          },
        },
      }),
    ]
  },
})
