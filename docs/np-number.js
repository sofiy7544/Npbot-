/* Номер відділення / поштомата з тексту, який ввів покупець (основний сайт і /go/).
 * «Відділення №5», «№ 5», «5», «5, вул. Садова» → "5"; «вул. Садова 5» → "" (це будинок).
 * Та сама логіка на сервері: server/src/domain/np-warehouses.ts → warehouseNumberFromText (тест порівнює обидві).
 * Без lookbehind — старі iPhone (Safari до 16.4) його не розуміють і не запустили б увесь файл. */
(function () {
  "use strict";
  var STREET = /(?:^|[^\p{L}])(?:вул(?:иця|иці)?|ул(?:ица)?|просп(?:ект)?|пр-?т|бульв?(?:ар)?|б-р|пров(?:улок)?|пер(?:еулок)?|площа|пл|шосе|набережна|буд(?:инок)?|дім|дом|кв(?:артира)?|street|st)(?![\p{L}])/iu;
  var WORD = /(?:^|[^\p{L}])(?:відділенн\p{L}*|отделени\p{L}*|відд?|отд|поштомат\p{L}*|почтомат\p{L}*|postomat|branch|пункт\p{L}*|нп|np)(?!\p{L})\.?\s*(?:"[^"]*"|«[^»]*»)?\s*[:#№-]?\s*(?:номер|№)?\s*(\d{1,6})(?![\p{L}\d/])/iu;
  var SIGN = /[№#]\s*(\d{1,6})(?![\p{L}\d/])/u;
  var BACK = /(?:^|[^\p{L}\d/])(\d{1,6})\s*(?:-?(?:те|тє|ше|ге|ме|е|ое))?\s*(?:відділ|отдел|поштом|почтом)/iu;
  window.npNumberFromText = function (text) {
    var s = String(text == null ? "" : text).trim(), m;
    if (!s) return "";
    if ((m = WORD.exec(s))) return m[1];
    if ((m = SIGN.exec(s)) && !STREET.test(s.slice(0, m.index))) return m[1];
    if ((m = BACK.exec(s)) && !STREET.test(s.slice(0, m.index))) return m[1];
    m = /^(\d{1,6})(?=$|\s*[,;:(])/.exec(s);
    return m ? m[1] : "";
  };
})();
