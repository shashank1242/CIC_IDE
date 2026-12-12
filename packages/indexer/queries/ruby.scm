; ---- definitions
(method name: (_) @name) @def.function
(singleton_method name: (_) @name) @def.method
(class name: (_) @name) @def.class
(module name: (_) @name) @def.module

; ---- references
(call receiver: (_) method: (identifier) @ref.member)
(call !receiver method: (identifier) @ref.call)
(superclass (constant) @ref.type)
(call receiver: (constant) @ref.type)

; ---- imports
((call
   method: (identifier) @_m
   arguments: (argument_list . (string (string_content) @import.source)))
 (#match? @_m "^(require|require_relative|load)$")) @import
