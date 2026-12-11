export const codeLines = [
  "import java.util.ArrayList;",
  "import java.util.List;",
  "public class Search {",
  "    public List<String> matching(List<String> items, String query) {",
  "        List<String> results = new ArrayList<>();",
  "        for (String item : items) if (item.contains(query)) results.add(item);",
  "        // The end index is exclusive; subtracting one drops the last result.",
  "        return results.subList(0, results.size() - 1);",
  "    }",
  "}"
];
