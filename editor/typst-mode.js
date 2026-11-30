// Lightweight highlighting; completion, types and diagnostics come from Tinymist.
export const typst={
  startState:()=>({math:false,string:false,comment:0,code:false}),
  token(stream,state){
    if(stream.sol())state.code=false;
    if(state.comment){if(stream.match('/*'))state.comment++;else if(stream.match('*/'))state.comment--;else stream.next();return 'comment';}
    if(state.string){let escaped=false,ch;while((ch=stream.next())!=null){if(ch==='"'&&!escaped){state.string=false;break;}escaped=ch==='\\'&&!escaped;}return 'string';}
    if(stream.match('//')){stream.skipToEnd();return 'comment';}
    if(stream.match('/*')){state.comment=1;return 'comment';}
    if(stream.sol()&&stream.match(/=+\s/)){stream.skipToEnd();return 'heading';}
    if(stream.match('$')){state.math=!state.math;return 'operator';}
    if(stream.match(/#(?:let|set|show|if|else|for|while|import|include|return|break|continue)\b/)){state.code=true;return 'keyword';}
    if(stream.match(/#[\p{L}_][\p{L}\p{N}_-]*/u)){state.code=true;return 'variableName';}
    if(stream.match(/@[\p{L}\p{N}_:-]+/u)||stream.match(/<[^<>\s]+>/))return 'labelName';
    if((state.code||state.math)&&stream.match('"')){state.string=true;return 'string';}
    if((state.code||state.math)&&stream.match(/\b\d+(?:\.\d+)?(?:pt|mm|cm|em|fr|%)?/))return 'number';
    if((state.code||state.math)&&stream.match(/\b(?:true|false|none|auto)\b/))return 'atom';
    if((state.code||state.math)&&stream.match(/[\p{L}_][\p{L}\p{N}_-]*/u))return 'variableName';
    if(stream.match(/[{}()[\],;:+*/^_=#]/))return 'operator';
    stream.next();return null;
  },
  languageData:{commentTokens:{line:'//',block:{open:'/*',close:'*/'}},closeBrackets:{brackets:['(', '[', '{', '"']}}
};
