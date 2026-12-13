# @flow-assist/plugin-ui

The screen vocabulary a plugin's frame is drawn from, in one home: the node types, the `Frame` the plugin sends whole whenever its screen changes, the events a client sends to move it, and the two pure checks — `valuePropFor` (which prop carries a stateful node's value) and `compatible` (whether the vocabulary numbers a plugin declares meet its client's). The package imports nothing — no dependencies, no DOM — so a browser renderer and a plugin in any runtime speak the same words; it ships with each host release under the host's version.
