; ---- definitions
(class_implementation . (identifier) @name) @def.class
(class_interface . (identifier) @name) @def.interface
(protocol_declaration . (identifier) @name) @def.interface
(method_definition (identifier) @name) @def.method
(function_definition
  declarator: (function_declarator declarator: (identifier) @name)) @def.function
(struct_specifier name: (type_identifier) @name body: (field_declaration_list)) @def.class
(enum_specifier name: (type_identifier) @name body: (enumerator_list)) @def.enum
(type_definition declarator: (type_identifier) @name) @def.type

; ---- references
(call_expression function: (identifier) @ref.call)
(message_expression method: (identifier) @ref.member)
(type_identifier) @ref.type

; ---- imports
(preproc_include path: (string_literal (string_content) @import.source)) @import
(preproc_include path: (system_lib_string) @import.source) @import
