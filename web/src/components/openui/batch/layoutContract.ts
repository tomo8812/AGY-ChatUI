// Ordered public slots. Previous positional slots remain at their original indexes.
// Native Web/PWA and the prebuilt Site consume the same contract.
export const batchLayoutContract = {
 Row:{children:'children',gap:'length',align:'rowAlign',justify:'justify',wrap:'wrap',width:'length',height:'length',border:'flag'},
 Col:{children:'children',gap:'length',align:'colAlign',justify:'justify',width:'length',height:'length',border:'flag'},
 Grid:{children:'children',columns:'number',minChildWidth:'number',gap:'length'},
 GridItem:{children:'children',colSpan:'number',rowSpan:'number'},
 Flow:{children:'children',gap:'length'},
 FlowItem:{children:'children',aspectWidth:'number',aspectHeight:'number',span:'number',border:'flag'},
 Divider:{thickness:'thickness',color:'string',size:'length',spacing:'length',flush:'flag'},
 Spacer:{minSize:'length'},
} as const;
export const batchLayoutDescriptions={
 Row:'Horizontal children, optional gap, alignment, distribution, wrap, width, height and border. Numeric gaps are existing 4px steps; string lengths are literal.',
 Col:'Vertical children. Omitted gap spaces adjacent component types; explicit zero disables it. Numeric gap uses 4px steps, CSS string lengths are literal.',
 Grid:'Equal tracks (default 3). The optional existing minChildWidth adapts tracks to available space. Numeric gap uses 4px steps; literal CSS lengths are supported.',
 GridItem:'Transparent group inside Grid; rendered children occupy the column and row spans.',
 Flow:'Pack children in a grid. An omitted gap is 16px, a numeric gap is in px.',
 FlowItem:'Soft aspect-ratio item inside Flow. Optional ratio numerator/denominator, column span and inset border.',
 Divider:'Rule oriented by its parent. Accepts existing thickness and optional color, size, spacing and flush.',
 Spacer:'Fill free main-axis space; minSize sets the minimum on that axis.',
};
