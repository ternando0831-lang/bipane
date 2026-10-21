// Windows Search (the system index) through its OLE DB provider: names — and file contents — found in milliseconds
// wherever Windows indexes (the user's folders by default). Places it does not cover are searched by walking them.
using System;
using System.Collections.Generic;
using System.Data.OleDb;
using System.Text;

namespace ShellHost {
  static class IndexSearch {
    const string Conn = "Provider=Search.CollatorDSO;Extended Properties='Application=Windows';";
    static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    /// <summary>SQL string literal body: ' doubled.</summary>
    static string Lit(string s) { return s.Replace("'", "''"); }

    /// <summary>LIKE pattern for a plain substring (%, _ and [ taken literally) or a * ? wildcard query.</summary>
    static string LikePattern(string q) {
      bool wild = q.IndexOf('*') >= 0 || q.IndexOf('?') >= 0;
      var sb = new StringBuilder();
      if (!wild) sb.Append('%');
      foreach (char c in q) {
        if (wild && c == '*') sb.Append('%');
        else if (wild && c == '?') sb.Append('_');
        else if (c == '%' || c == '_' || c == '[') sb.Append('[').Append(c).Append(']');
        else sb.Append(c);
      }
      if (!wild) sb.Append('%');
      return Lit(sb.ToString());
    }

    static string Scope(string dir) {
      return "SCOPE='file:" + Lit(dir.TrimEnd('\\').Replace('\\', '/')) + "/'";
    }

    /// <summary>Does the index hold anything under `dir`? (No rows = not indexed, or empty: walking finds out.)</summary>
    public static string Covered(string dir) {
      using (var c = new OleDbConnection(Conn)) {
        c.Open();
        using (var cmd = new OleDbCommand("SELECT TOP 1 System.ItemUrl FROM SystemIndex WHERE " + Scope(dir), c))
        using (var r = cmd.ExecuteReader()) return J.Obj("covered", J.B(r.Read()));
      }
    }

    /// <summary>
    /// Items under `dir` whose name matches `q` (substring, or * ? wildcards); with `content`, also those whose text
    /// contains every word of `q` (as word prefixes). Rows: [path, attributes, size, mtime ms, ctime ms]. With `skip`,
    /// what the folder walk leaves out is left out here too, as from Everything's answer (Everything.Enterable): a
    /// project's node_modules\…\index.js filled the results from the index only (R5).
    /// </summary>
    public static string Query(string dir, string q, bool content, int max, bool includeHidden, string[] skip) {
      q = q.Trim();
      if (q.Length == 0) return "{\"rows\":[]}";
      var where = new StringBuilder(Scope(dir));
      string name = "System.FileName LIKE '" + LikePattern(q) + "'";
      if (content) {
        var terms = new List<string>();
        foreach (var w in q.Split(new[] { ' ', '　', '\t' }, StringSplitOptions.RemoveEmptyEntries)) {
          string t = w.Replace("\"", "").Replace("*", "").Replace("?", "");
          if (t.Length > 0) terms.Add("\"" + t + "*\"");
        }
        if (terms.Count > 0) where.Append(" AND (").Append(name).Append(" OR CONTAINS(*,'").Append(Lit(string.Join(" AND ", terms))).Append("'))");
        else where.Append(" AND ").Append(name);
      } else where.Append(" AND ").Append(name);
      max = Math.Max(1, Math.Min(max, 20000));
      // (room for what the filter takes out, as Everything is asked for)
      string sql = "SELECT TOP " + (skip == null ? max : Math.Min(max * 2, 40000)) +
        " System.ItemUrl, System.FileAttributes, System.Size, System.DateModified, System.DateCreated FROM SystemIndex WHERE " + where;
      var sb = new StringBuilder("{\"rows\":[");
      bool first = true;
      int kept = 0;
      string root = dir.TrimEnd('\\') + "\\";
      var skipSet = skip == null ? null : new HashSet<string>(skip, StringComparer.OrdinalIgnoreCase);
      var seen = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
      using (var c = new OleDbConnection(Conn)) {
        c.Open();
        using (var cmd = new OleDbCommand(sql, c))
        using (var r = cmd.ExecuteReader()) {
          while (r.Read() && kept < max) {
            string url = r.IsDBNull(0) ? null : r.GetValue(0) as string;
            if (url == null || !url.StartsWith("file:", StringComparison.OrdinalIgnoreCase)) continue;
            string path = url.Substring(5).Replace('/', '\\');
            if (skipSet != null && path.StartsWith(root, StringComparison.OrdinalIgnoreCase)) {
              // every folder between the root and the item must be one the walk would go into
              bool enter = true;
              for (int sep = path.IndexOf('\\', root.Length); sep > 0 && enter; sep = path.IndexOf('\\', sep + 1))
                enter = Everything.Enterable(path.Substring(0, sep), includeHidden, skipSet, seen);
              if (!enter) continue;
            }
            kept++;
            long attr = r.IsDBNull(1) ? 0 : Convert.ToInt64(r.GetValue(1));
            double size = r.IsDBNull(2) ? 0 : Convert.ToDouble(r.GetValue(2));
            if (!first) sb.Append(',');
            first = false;
            sb.Append('[').Append(J.Q(path)).Append(',').Append(attr).Append(',').Append(J.N(size)).Append(',')
              .Append(J.N(Ms(r, 3))).Append(',').Append(J.N(Ms(r, 4))).Append(']');
          }
        }
      }
      return sb.Append("]}").ToString();
    }

    /// <summary>The index keeps dates in UTC without saying so.</summary>
    static double Ms(OleDbDataReader r, int i) {
      if (r.IsDBNull(i)) return 0;
      var v = r.GetValue(i);
      if (!(v is DateTime)) return 0;
      return (DateTime.SpecifyKind((DateTime)v, DateTimeKind.Utc) - Epoch).TotalMilliseconds;
    }
  }
}
