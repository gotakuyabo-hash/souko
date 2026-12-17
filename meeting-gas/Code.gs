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

    if (type === DocumentApp.ElementType.PARAGRAPH) {
      var paragraph = child.asParagraph();
      var paragraphText = paragraph.getText();
      var style = paragraph.getHeading();
      var glyph = typeof paragraph.getGlyphType === "function"
        ? paragraph.getGlyphType()
        : null;
      var listType = "";

      if (glyph === DocumentApp.GlyphType.BULLET) listType = "BULLET";
      if (glyph === DocumentApp.GlyphType.NUMBER) listType = "NUMBER";
      if (!listType &&
          typeof paragraph.getListId === "function" &&
          paragraph.getListId()) {
        listType = "BULLET";
      }

      elements.push({
        elementIndex: elementIndex++,
        type: "PARAGRAPH",
        text: paragraphText,
        heading: style ? String(style) : "",
        styleType: style ? String(style) : "",
        listType: listType,
        nestingLevel: listType && typeof paragraph.getNestingLevel === "function"
          ? paragraph.getNestingLevel()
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
    var text = line.replace(/^[\t ]+/, "");
    var indent = (line.match(/^[\t ]*/)[0].match(/\t/g) || []).length +
      Math.floor((line.match(/^[\t ]*/)[0].match(/  /g) || []).length);
    var listMatch = text.match(/^([\-*•])\s*(.*)$/);
    var numberMatch = text.match(/^(\d+[.)])\s*(.*)$/);

    headingOffset++;
    var paragraph = body.insertParagraph(headingOffset, listMatch ? listMatch[2] : (numberMatch ? numberMatch[2] : text));
    if (listMatch) {
      if (typeof paragraph.setGlyphType === "function") {
        paragraph.setGlyphType(DocumentApp.GlyphType.BULLET);
      }
      if (indent > 0 && typeof paragraph.setNestingLevel === "function") {
        paragraph.setNestingLevel(indent);
      }
    } else if (numberMatch) {
      if (typeof paragraph.setGlyphType === "function") {
        paragraph.setGlyphType(DocumentApp.GlyphType.NUMBER);
      }
      if (indent > 0 && typeof paragraph.setNestingLevel === "function") {
        paragraph.setNestingLevel(indent);
      }
    }
  });

  doc.saveAndClose();
}
