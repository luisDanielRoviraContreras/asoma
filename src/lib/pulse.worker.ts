/** Marca el paso de la grabación. Los relojes de la página se frenan al esconderla; los de aquí, no. */
setInterval(() => postMessage(0), 1000 / 30)
