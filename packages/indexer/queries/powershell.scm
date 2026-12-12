; ---- definitions
(function_statement (function_name) @name) @def.function
(class_statement . (simple_name) @name) @def.class
(class_method_definition (simple_name) @name) @def.method

; ---- references
(command command_name: (command_name) @ref.call)

; ---- imports
((command
   command_name: (command_name) @_c
   command_elements: (command_elements (generic_token) @import.source))
 (#match? @_c "^[Ii]mport-[Mm]odule$")) @import
(command
  (command_invokation_operator)
  command_name: (command_name_expr (command_name) @import.source)) @import
