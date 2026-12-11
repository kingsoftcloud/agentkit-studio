export function createNativeAuthoringButton({ React, authoring, MenuItemButton }) {
  const { createElement: h } = React;
  return function NativeAuthoringButton({ inputActions, onClose }) {
    return h(MenuItemButton, {
      disabled: !inputActions,
      onSelect: () => { onClose(); authoring.request(); },
    }, '创建 Agent');
  };
}
