; ---- definitions
((call
   target: (identifier) @_k
   (arguments (alias) @name))
 (#match? @_k "^(defmodule|defprotocol|defimpl)$")) @def.module

((call
   target: (identifier) @_k
   (arguments [
     (identifier) @name
     (call target: (identifier) @name)
     (binary_operator left: (call target: (identifier) @name))
   ]))
 (#match? @_k "^(def|defp|defmacro|defmacrop|defguard|defguardp|defdelegate)$")) @def.function

; ---- references
(call target: (identifier) @ref.call)
(call target: (dot right: (identifier) @ref.member))

; ---- imports
((call
   target: (identifier) @_k
   (arguments (alias) @import.source))
 (#match? @_k "^(alias|import|require|use)$")) @import
