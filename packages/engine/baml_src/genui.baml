generator typescript {
  output_type "typescript"
  output_dir "../src/genui"
  version "0.226.3"
  module_format "esm"
}

// Generation requires a client declaration. Production calls only parse APIs.
client<llm> Offline {
  provider openai
  options {
    model "offline-unused"
    api_key "unused"
    base_url "http://127.0.0.1:1"
  }
}

class DiagramProps {
  kind "flowchart" | "sequence" | "er"
  code string
}
class Diagram {
  type "Diagram"
  props DiagramProps
}
class TableProps {
  cols string[]
  rows string[][]
  sortable bool?
}
class Table {
  type "Table"
  props TableProps
}
class ChoiceOption {
  id string
  label string
  desc string?
}
class ChoiceProps {
  q string
  opts ChoiceOption[]
}
class Choice {
  type "Choice"
  props ChoiceProps
}
class FormField {
  name string
  label string
  type "text" | "number" | "select" | "boolean"
  def (string | int | float | bool | null | string[] | map<string, string>)?
  opts string[]?
}
class FormProps {
  title string
  fields FormField[]
}
class Form {
  type "Form"
  props FormProps
}
class TabItem {
  label string
  body string
}
class TabsProps {
  items TabItem[]
}
class Tabs {
  type "Tabs"
  props TabsProps
}
class KeyValueItem {
  k string
  v string
}
class KeyValueCardProps {
  title string?
  items KeyValueItem[]
}
class KeyValueCard {
  type "KeyValueCard"
  props KeyValueCardProps
}

function ParseMacro(input: string) -> Diagram | Table | Choice | Form | Tabs | KeyValueCard {
  client Offline
  prompt #"{{ input }} {{ ctx.output_format }}"#
}
