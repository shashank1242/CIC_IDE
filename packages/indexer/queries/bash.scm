; ---- definitions
(function_definition name: (word) @name) @def.function

; ---- references
(command name: (command_name (word) @ref.call))

; ---- imports
((command
   name: (command_name (word) @_c)
   argument: (_) @import.source)
 (#match? @_c "^(source|\\.)$")) @import
