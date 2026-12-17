/**
 * Google Docs meeting tile backend.
 * Deploy as a Web App with "Execute as: Me" and "Who has access: Anyone"
 * (or restrict as needed). Grant google.script.container.only / docs / drive.
 */

function doGet(e) {
  return handleRequest(e && e.parameter ? e.parameter : {}, null);
}

function doPost(e) {
  var params = {};
  if (e && e.postData && e.postData.contents) {
    try { params = JSON.parse(e.postData.contents); } catch (_) {}
  }
  return handleRequest(params, e);
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleRequest(params, request) {
  try {
    var action = String(params.action || "getDocument");
    var docId = String(params.docId || "").trim();

    if (action === "list") {
      var type = String(params.type || "").trim().toLowerCase();
      return jsonResponse({ ok: true, data: listMeetingDocuments(type) });
    }

    if (action === "getDocument") {
      if (!docId) throw new Error("docId is required");
      return jsonResponse({ ok: true, data: readMeetingDocument(docId) });
    }

    if (action === "latest_morning") {
      var date = String(params.date || "").trim();
      var matched = findLatestMorningDocument(date);
      if (!matched) throw new Error("朝礼データが見つかりません");
      var data = readMeetingDocument(matched.id);
      data.id = matched.id;
      data.docId = matched.id;
      data.docUrl = "https://docs.google.com/document/d/" + matched.id + "/edit";
      data.meta = { date: date };
      return jsonResponse({ ok: true, data: data, docId: matched.id, docUrl: data.docUrl });
    }

    if (action === "updateBlock") {
      if (!docId) throw new Error("docId is required");
      var headingText = String(params.headingText || "");
      var bodyText = String(params.bodyText || "");
      if (!headingText) throw new Error("headingText is required");
      updateHeadingBlock(docId, headingText, bodyText);
      return jsonResponse({ ok: true });
    }

    throw new Error("Unknown action: " + action);
  } catch (error) {
    return jsonResponse({ ok: false, error: String(error && error.message ? error.message : error) });
  }
}

function listMeetingDocuments(type) {
  var search = 'mimeType="application/vnd.google-apps.document" and trashed=false';
  var files = DriveApp.searchFiles(search);
  var docs = [];

  while (files.hasNext() && docs.length < 100) {
    var file = files.next();
    var title = file.getName();
    var isMorning = title.indexOf("朝礼") >= 0;
    if (type === "morning" && !isMorning) continue;
    if (type === "" && isMorning) continue;

    docs.push({
      id: file.getId(),
      title: title
    });
  }

  docs.sort(function (a, b) {
    return b.title.localeCompare(a.title, "ja");
  });
  return docs;
}

function findLatestMorningDocument(date) {
  var compactDate = String(date || "").replace(/-/g, "");
  var docs = listMeetingDocuments("morning");
  var exact = docs.find(function (doc) {
    var title = String(doc.title || "");
    return title.indexOf(compactDate) >= 0 ||
      title.indexOf(String(date || "")) >= 0;
  });
  return exact || docs[0] || null;
}

function readMeetingDocument(docId) {
  var doc = DocumentApp.openById(docId);
  var body = doc.getBody();
  var elements = [];
  var elementIndex = 0;

  for (var i = 0; i < body.getNumChildren(); i++) {
    var child = body.getChild(i);
    var type = child.getType();

    if (type === DocumentApp.ElementType.PARAGRAPH ||
        type === DocumentApp.ElementType.LIST_ITEM) {
      var paragraph = type === DocumentApp.ElementType.LIST_ITEM
        ? child.asListItem()
        : child.asParagraph();
      var rawText = paragraph.getText();
      var paragraphText = rawText.replace(/^[\t ]+/, "");
      var style = typeof paragraph.getHeading === "function"
        ? paragraph.getHeading()
        : null;
      var glyph = typeof paragraph.getGlyphType === "function"
        ? paragraph.getGlyphType()
        : null;
      var listType = getListType(paragraph, type, glyph);
      var indentLevel = getParagraphIndentLevel(paragraph, rawText);
      var isListItem = type === DocumentApp.ElementType.LIST_ITEM;
      var nestingMethodAvailable = isListItem &&
        typeof paragraph.getNestingLevel === "function";
      var nestingLevel = nestingMethodAvailable
        ? paragraph.getNestingLevel()
        : (isListItem ? 0 : indentLevel);
      nestingLevel = Math.max(0, Number(nestingLevel) || 0);

      elements.push({
        elementIndex: elementIndex++,
        type: type === DocumentApp.ElementType.LIST_ITEM ? "LIST_ITEM" : "PARAGRAPH",
        text: paragraphText,
        heading: style ? String(style) : "",
        styleType: style ? String(style) : "",
        listType: listType,
        nestingLevel: nestingLevel,
        indentLevel: nestingLevel,
        level: nestingLevel + 1,
        indentStart: typeof paragraph.getIndentStart === "function"
          ? Number(paragraph.getIndentStart()) || 0
          : 0,
        leftIndent: typeof paragraph.getLeftIndent === "function"
          ? Number(paragraph.getLeftIndent()) || 0
          : 0,
        canEdit: true
      });
    } else if (type === DocumentApp.ElementType.TABLE) {
      var table = child.asTable();
      var rows = [];
      for (var r = 0; r < table.getNumRows(); r++) {
        var row = table.getRow(r);
        var values = [];
        for (var c = 0; c < row.getNumCells(); c++) {
          values.push(row.getCell(c).getText());
        }
        rows.push(values);
      }
      elements.push({
        elementIndex: elementIndex++,
        type: "TABLE",
        text: rows.map(function (cells) { return cells.join(" | "); }).join("\n"),
        tableData: rows,
        canEdit: true
      });
    }
  }

  return {
    title: doc.getName(),
    elements: elements
  };
}

function getListType(paragraph, elementType, glyph) {
  var glyphName = glyph ? String(glyph).toUpperCase() : "";
  if (glyphName.indexOf("NUMBER") >= 0 ||
      glyphName.indexOf("DECIMAL") >= 0 ||
      glyphName.indexOf("LATIN") >= 0 ||
      glyphName.indexOf("ROMAN") >= 0 ||
      glyphName.indexOf("ZERO") >= 0) {
    return "NUMBER";
  }

  if (elementType === DocumentApp.ElementType.LIST_ITEM) {
    if (typeof paragraph.getListId === "function" && paragraph.getListId()) {
      return glyphName ? "BULLET" : "BULLET";
    }
  }

  if (glyph === DocumentApp.GlyphType.BULLET) return "BULLET";
  if (glyph === DocumentApp.GlyphType.NUMBER) return "NUMBER";
  if (typeof paragraph.getListId === "function" && paragraph.getListId()) {
    return "BULLET";
  }
  return "";
}

function getParagraphIndentLevel(paragraph, rawText) {
  var indent = 0;
  var prefix = String(rawText || "").match(/^[\t ]*/)[0];
  indent += (prefix.match(/\t/g) || []).length;

  var twoSpaces = prefix.replace(/\t/g, "").match(/ {2}/g);
  indent += twoSpaces ? twoSpaces.length : 0;

  if (typeof paragraph.getIndentStart === "function") {
    var indentStart = Number(paragraph.getIndentStart()) || 0;
    if (indentStart > 0) {
      indent = Math.max(indent, Math.round(indentStart / 36));
    }
  }
  if (typeof paragraph.getLeftIndent === "function") {
    var leftIndent = Number(paragraph.getLeftIndent()) || 0;
    if (leftIndent > 0) {
      indent = Math.max(indent, Math.round(leftIndent / 36));
    }
  }
  return indent;
}

function updateHeadingBlock(docId, headingText, bodyText) {
  var doc = DocumentApp.openById(docId);
  var body = doc.getBody();
  var headingIndex = -1;

  for (var i = 0; i < body.getNumChildren(); i++) {
    var child = body.getChild(i);
    if (child.getType() === DocumentApp.ElementType.PARAGRAPH &&
        child.asParagraph().getText() === headingText) {
      headingIndex = i;
      break;
    }
  }
  if (headingIndex < 0) throw new Error("Heading not found: " + headingText);

  var endIndex = body.getNumChildren();
  for (var j = headingIndex + 1; j < body.getNumChildren(); j++) {
    var next = body.getChild(j);
    if (next.getType() === DocumentApp.ElementType.PARAGRAPH) {
      var heading = next.asParagraph().getHeading();
      if (heading && heading !== DocumentApp.ParagraphHeading.NORMAL) {
        endIndex = j;
        break;
      }
    }
  }

  for (var k = endIndex - 1; k > headingIndex; k--) {
    body.getChild(k).removeFromParent();
  }

  var lines = String(bodyText || "").replace(/\r/g, "").split("\n");
  var headingOffset = headingIndex;
  lines.forEach(function (line) {
    var prefix = line.match(/^[\t ]*/)[0];
    var text = line.replace(/^[\t ]+/, "");
    var indent = (prefix.match(/\t/g) || []).length +
      (prefix.replace(/\t/g, "").match(/ {2}/g) || []).length;
    var listMatch = text.match(/^([\-*•])\s*(.*)$/);
    var numberMatch = text.match(/^(\d+[.)])\s*(.*)$/);

    headingOffset++;
    if (listMatch) {
      var bullet = body.insertListItem(headingOffset, listMatch[2]);
      if (typeof bullet.setNestingLevel === "function" && indent > 0) {
        bullet.setNestingLevel(indent);
      }
      if (typeof bullet.setGlyphType === "function") {
        bullet.setGlyphType(DocumentApp.GlyphType.BULLET);
      }
    } else if (numberMatch) {
      var numbered = body.insertListItem(headingOffset, numberMatch[2]);
      if (typeof numbered.setNestingLevel === "function" && indent > 0) {
        numbered.setNestingLevel(indent);
      }
      if (typeof numbered.setGlyphType === "function") {
        numbered.setGlyphType(DocumentApp.GlyphType.NUMBER);
      }
    } else {
      var paragraph = body.insertParagraph(headingOffset, text);
      if (indent > 0 && typeof paragraph.setIndentStart === "function") {
        paragraph.setIndentStart(indent * 36);
      }
      /*
       * Plain indented lines are stored as paragraphs.  The indentation is
       * read back in getParagraphIndentLevel(), so the frontend can render it.
       */
    }
  });

  doc.saveAndClose();
}
